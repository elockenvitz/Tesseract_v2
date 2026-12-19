-- =============================================================================
-- Investment lists: organization isolation at the database boundary
--
-- STATUS: LOCALLY IMPLEMENTED AND LOCALLY TESTED. NOT APPLIED ANYWHERE.
--   Validated on a throwaway PostgreSQL 17.11 cluster against a fixture that
--   reproduces the live policies, helpers and data shapes. NOT yet validated
--   against staging or production, and NOT authorized for either.
--
-- -----------------------------------------------------------------------------
-- WHAT IS ACTUALLY WRONG
-- -----------------------------------------------------------------------------
--
-- The live policies (read from production, 2026-12-19) decide access from
-- creator identity and collaboration rows alone. No policy on any of the three
-- tables mentions an organization:
--
--   asset_lists  SELECT  created_by = auth.uid() OR user_has_list_collaboration(id)
--                INSERT  WITH CHECK (created_by = auth.uid())
--                UPDATE  USING/WITH CHECK (created_by = auth.uid())
--                DELETE  USING (created_by = auth.uid())
--
--   asset_list_items        all four verbs route through the list's owner or a
--                           'write' collaboration
--   asset_list_collaborations
--                ALL     USING (caller owns the parent list)
--                SELECT  USING (user_id = auth.uid())
--
-- Three consequences, in order of severity:
--
--   1. A collaboration row is a grant that OUTLIVES the organization. Add a
--      user from firm B to a list in firm A and they read it, for as long as
--      the row exists, whatever happens to their membership. Revoking their
--      organization membership removes nothing.
--
--   2. Any authenticated user may create a list stamped with ANY
--      organization_id. INSERT checks only `created_by = auth.uid()`. The
--      organization column is caller-controlled on write.
--
--   3. An owner may MOVE a list between organizations, or strip its
--      organization entirely, because UPDATE's WITH CHECK also tests only
--      `created_by = auth.uid()`. A list under one firm's governance can be
--      walked out of it.
--
-- -----------------------------------------------------------------------------
-- ON THE OMITTED `WITH CHECK` -- WHAT POSTGRES ACTUALLY DOES
-- -----------------------------------------------------------------------------
--
-- It is tempting to read `with_check = (none)` on the collaborations ALL
-- policy as "writes are unvalidated". That is WRONG, and acting on it would
-- have produced a migration fixing a bug that does not exist while missing the
-- one that does.
--
-- PostgreSQL rules, as they actually apply here:
--
--   * For a policy with no WITH CHECK, the USING expression is ALSO used as
--     the check on rows being written. So the collaborations ALL policy does
--     validate INSERT and UPDATE -- against "caller owns the parent list".
--   * For SELECT and DELETE, WITH CHECK is not applicable at all; its absence
--     means nothing.
--   * For INSERT, only WITH CHECK applies; USING is not consulted.
--   * On UPDATE, USING gates the OLD row and WITH CHECK gates the NEW one.
--
-- So the real collaboration defect is not "unchecked". It is that the check
-- constrains only the LIST and never the TARGET USER: a list owner may add
-- any user in any organization, which is precisely the cross-organization
-- bridge this migration has to close.
--
-- -----------------------------------------------------------------------------
-- WHY ORGANIZATION MEMBERSHIP IS ADDED AS A GATE, NOT AS A GRANT
-- -----------------------------------------------------------------------------
--
-- The obvious migration -- "members of the organization can read its lists" --
-- would be a catastrophic widening. Today a private list is visible to its
-- owner and the people they shared it with. Making organization membership
-- SUFFICIENT would publish every analyst's working list to the whole firm in
-- one statement, and it would look like a security improvement while doing it.
--
-- Organization membership is therefore NECESSARY AND NOT SUFFICIENT. Every
-- policy below is the existing predicate AND an organization gate. Nobody
-- gains access they did not have. Access is only ever removed.
--
-- -----------------------------------------------------------------------------
-- PERSONAL LISTS (organization_id IS NULL) -- MEASURED, NOT ASSUMED
-- -----------------------------------------------------------------------------
--
-- Production inventory, read 2026-12-19. It is NOT the staging inventory, and
-- a migration written against the staging shape would have broken production:
--
--   asset_lists total                                  72
--   organization_id IS NULL                            70   (97%)
--     of which is_default (personal defaults)          62
--     of which NOT is_default (ambiguous legacy)        8
--       of those, populated                             3
--   organization_id IS NOT NULL                         2
--   lists carrying a collaboration                      3   (all null-org)
--   content_mode = 'screen' (saved screens)             3
--
-- Any policy requiring a non-null organization_id to grant access would have
-- locked owners out of 70 of 72 production lists, including every personal
-- default. So a null organization is treated as its own scope -- never as a
-- wildcard, and never backfilled, deleted or inferred from the creator or from
-- the currently selected organization.
--
-- The three shared lists were each checked: in all three the owner and the
-- collaborator share an active organization. The shared-organization rule
-- below therefore preserves every existing authorized collaboration while
-- making a genuine cross-organization bridge impossible.
--
-- -----------------------------------------------------------------------------
-- WHY NOT current_org_id()
-- -----------------------------------------------------------------------------
--
-- `current_org_id()` reads `users.current_organization_id` -- a value the user
-- selects -- and returns it only if an active, unexpired membership backs it.
-- So it is not forgeable, but it IS mutable: a user in two firms flips it at
-- will. It answers "which of my organizations am I acting in", which is a UI
-- question, not "may this row be shown to me", which is the security question.
--
-- Authority here is derived from the ROW's own organization_id checked against
-- verified membership, so switching organizations cannot change what a user is
-- entitled to -- only what they are currently looking at.
--
-- -----------------------------------------------------------------------------
-- SAVED SCREENS
-- -----------------------------------------------------------------------------
--
-- Saved screens are `asset_lists` rows with content_mode = 'screen', so they
-- inherit every policy below with no special case. Two things that deliberately
-- do NOT follow from reading a screen definition:
--
--   * Reading the definition grants nothing over the securities it selects.
--     The screen stores criteria, not membership; the engine re-evaluates
--     against whatever the reader is independently entitled to see.
--   * Reading the definition grants nothing over any list produced from it.
--     A list created from a screen is an ordinary row with its own
--     organization_id and its own policies.
--
-- -----------------------------------------------------------------------------
-- RLS POSTURE
-- -----------------------------------------------------------------------------
--
-- RLS is already enabled on all three tables; this migration asserts it rather
-- than assuming it. No grant is widened. No anon grant is introduced. Every
-- policy targets `authenticated` only. service_role continues to bypass RLS by
-- its BYPASSRLS attribute, which is why no test below uses it as evidence.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------

-- `is_member_of_org` exists already and is used by policies across the schema,
-- but it tests only `status` and ignores `expires_at`. An expired membership
-- whose status was never flipped still passes it. Rather than change a function
-- the whole schema depends on -- which is a far wider blast radius than this
-- lane is authorized for -- the list policies use their own stricter helper.
-- The looser one is recorded as a follow-up, not silently relied upon.
create or replace function public.is_active_member_of_org(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
    from organization_memberships m
    where m.organization_id = p_org_id
      and m.user_id = auth.uid()
      and coalesce(m.status, 'active') = 'active'
      and (m.expires_at is null or m.expires_at > now())
  );
$$;

comment on function public.is_active_member_of_org(uuid) is
  'Active, unexpired membership of the given organization by the calling user. '
  'Stricter than is_member_of_org, which ignores expires_at. SECURITY DEFINER '
  'so a policy can consult memberships without the caller needing to read them.';

-- Do two users share an organization they are both currently active in?
--
-- This is what bounds a PERSONAL (null-organization) list. Such a list has no
-- organization of its own, so "members of its organization" is undefined. The
-- answer is not "anyone the owner names" -- that is the bridge -- it is
-- "someone already inside the firm the owner is inside".
create or replace function public.users_share_active_org(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  /*
   * There is deliberately NO `p_a = p_b` short-circuit here.
   *
   * An earlier version had one, and it made this function contradict the
   * sentence directly below it. `users_share_active_org(X, X)` returned true
   * for a user whose only membership had EXPIRED, while
   * `is_active_member_of_org` on that same membership correctly returned
   * false. The two helpers disagreed about the same person.
   *
   * It was load-bearing by accident: it was the only reason a person with no
   * live membership still reached their own personal list. That exemption is
   * real and wanted, but it belongs in `list_org_gate`, where a reader looking
   * for "who can see this list" will find it — not buried in a membership
   * predicate as a side effect.
   *
   * How it was found: injecting the removal of the gate's owner clause did NOT
   * break the suite. The assertions were passing for the wrong reason, and the
   * injection is the only thing that said so.
   */
  select p_a is not null and p_b is not null and exists (
    select 1
    from organization_memberships a
    join organization_memberships b on b.organization_id = a.organization_id
    where a.user_id = p_a
      and b.user_id = p_b
      and coalesce(a.status, 'active') = 'active'
      and coalesce(b.status, 'active') = 'active'
      and (a.expires_at is null or a.expires_at > now())
      and (b.expires_at is null or b.expires_at > now())
  );
$$;

comment on function public.users_share_active_org(uuid, uuid) is
  'True when both users hold an active, unexpired membership of the same '
  'organization. Bounds collaboration on personal (null-organization) lists.';

-- Is some OTHER user an active member of this organization?
--
-- This one is not a convenience. A policy's subquery is evaluated under the
-- CALLER's row-level security, and `organization_memberships` has RLS with
-- eight policies on it, the relevant one restricting a user to their own rows.
-- So an inline `EXISTS (SELECT 1 FROM organization_memberships WHERE user_id =
-- <the person being shared with>)` inside a policy returns NOTHING, however
-- true it is -- the list owner cannot see anyone else's membership row.
--
-- The first draft of this migration did exactly that. It passed the
-- cross-organization assertion and FAILED the one that checks sharing with a
-- colleague still works: the check was denying everybody, which looks like
-- security and is actually an outage. Worse, the cross-organization assertion
-- was then passing VACUOUSLY -- for the wrong reason.
--
-- SECURITY DEFINER lifts only this one question out of the caller's view. It
-- discloses nothing: it answers a boolean the caller must already be able to
-- act on, and it is callable only by `authenticated`.
create or replace function public.user_is_active_member_of_org(p_user uuid, p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select p_user is not null and p_org_id is not null and exists (
    select 1
    from organization_memberships m
    where m.organization_id = p_org_id
      and m.user_id = p_user
      and coalesce(m.status, 'active') = 'active'
      and (m.expires_at is null or m.expires_at > now())
  );
$$;

comment on function public.user_is_active_member_of_org(uuid, uuid) is
  'Active, unexpired membership of an organization by an ARBITRARY user. '
  'SECURITY DEFINER because organization_memberships has RLS and a policy '
  'subquery runs under the caller''s row-level security, so an inline EXISTS '
  'would silently deny every share.';

-- The organization gate for one list row.
--
-- Null organization  -> the owner, or someone who shares an active
--                       organization with the owner. Never a stranger.
-- Real organization  -> active membership of THAT organization. Not the
--                       caller's currently selected organization: the row's.
create or replace function public.list_org_gate(p_org_id uuid, p_owner uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select case
    /*
     * A person always reaches their OWN list.
     *
     * On production, measured 2026-12-19, SIX lists have an owner holding no
     * active unexpired membership anywhere. All six are personal and empty.
     * Those owners must keep them: a personal list has no organization to be
     * revoked from, so authorship is what entitles them to it.
     *
     * ── What this clause is, and what it is not ────────────────────────────
     *
     * It is NOT a bug fix. Before it existed, those six owners still reached
     * their lists — because `users_share_active_org(X, X)` had a `p_a = p_b`
     * short-circuit that returned true for any self-comparison, expired
     * membership or not. The exemption was already there, by accident, in a
     * function documented as requiring an active membership on both sides.
     *
     * I reported that as an imminent six-owner lockout. That was wrong, and
     * the injection test is what corrected it: deleting this clause did not
     * break a single assertion, because the short-circuit was still carrying
     * it. A passing suite said the clause mattered; the injection said it did
     * not.
     *
     * So the exemption now lives HERE, stated, and the short-circuit is gone
     * from the helper, which no longer contradicts its own contract. Net
     * authorization is unchanged; where it is written has changed, and one
     * helper stopped lying.
     *
     * This grants nothing. `created_by = auth.uid()` is already required by
     * every policy that calls the gate, so this clause can only return true
     * where the caller was already the owner.
     *
     * ── Why this sits INSIDE the personal branch and not above it ──────────
     *
     * A first version short-circuited before the organization test, so an
     * owner kept any list they authored. That is wrong for an
     * ORGANIZATION-scoped list: such a list belongs to the firm, and
     * "membership revoked removes access" is an explicit requirement. An
     * analyst who leaves the firm does not keep the firm's list because they
     * happened to create it.
     *
     * A PERSONAL list is the opposite case. It has no organization to revoke
     * from, so membership is not what entitles the owner to it — authorship
     * is. The short-circuit therefore belongs here and nowhere else.
     */
    when p_org_id is not null then public.is_active_member_of_org(p_org_id)
    when p_owner = auth.uid() then true
    else public.users_share_active_org(p_owner, auth.uid())
  end;
$$;

comment on function public.list_org_gate(uuid, uuid) is
  'Organization gate for an asset_lists row. NECESSARY, never sufficient: '
  'every policy ANDs it with the existing owner/collaborator predicate, so no '
  'list becomes visible to anyone who could not already see it.';

grant execute on function public.is_active_member_of_org(uuid) to authenticated;
grant execute on function public.users_share_active_org(uuid, uuid) to authenticated;
grant execute on function public.user_is_active_member_of_org(uuid, uuid) to authenticated;
grant execute on function public.list_org_gate(uuid, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- asset_lists
-- -----------------------------------------------------------------------------

alter table public.asset_lists enable row level security;

drop policy if exists "Users can read own or shared lists" on public.asset_lists;
create policy "Lists are read by their owner or a collaborator, inside the org"
  on public.asset_lists
  for select
  to authenticated
  using (
    -- Existing predicate, unchanged.
    (created_by = auth.uid() or public.user_has_list_collaboration(id))
    -- New gate. Removes access; grants none.
    and public.list_org_gate(organization_id, created_by)
  );

drop policy if exists "Users can create their own lists" on public.asset_lists;
create policy "A list is created by its own author, in an org they belong to"
  on public.asset_lists
  for insert
  to authenticated
  with check (
    created_by = auth.uid()
    -- Closes consequence 2: the organization column was caller-controlled, so
    -- anyone could stamp a row with any firm's id.
    and (organization_id is null or public.is_active_member_of_org(organization_id))
  );

drop policy if exists "Simple ownership update access for asset lists" on public.asset_lists;
create policy "A list is updated by its owner, and cannot change hands"
  on public.asset_lists
  for update
  to authenticated
  using (
    created_by = auth.uid()
    and public.list_org_gate(organization_id, created_by)
  )
  with check (
    -- WITH CHECK guards the NEW row. Without it an owner could rewrite
    -- created_by and hand the list to someone else; the organization clause
    -- stops them stamping it with a firm they do not belong to. Reassignment
    -- between organizations is blocked by the trigger below, which is the only
    -- place OLD and NEW are both visible.
    created_by = auth.uid()
    and (organization_id is null or public.is_active_member_of_org(organization_id))
  );

drop policy if exists "Users can delete their own lists" on public.asset_lists;
create policy "A list is deleted by its owner, inside the org"
  on public.asset_lists
  for delete
  to authenticated
  using (
    created_by = auth.uid()
    and public.list_org_gate(organization_id, created_by)
  );

-- Organization reassignment.
--
-- A policy cannot express this: WITH CHECK sees only the new row, so
-- "organization_id did not change" is unsayable there. A BEFORE UPDATE trigger
-- is the smallest construct that sees both.
--
-- Adopting an organization for a list that had none is allowed, because that is
-- the one legitimate transition -- a personal list being brought under a firm's
-- governance by its own owner, who must be a member of that firm. Every other
-- change, including stripping the organization back off, is refused: that is
-- how a list walks out of the governance it was placed under.
create or replace function public.asset_lists_block_org_reassignment()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.organization_id is distinct from old.organization_id then
    if old.organization_id is null
       and new.organization_id is not null
       and public.is_active_member_of_org(new.organization_id) then
      return new;
    end if;
    raise exception
      'A list cannot be moved between organizations (list %, % -> %)',
      old.id, old.organization_id, new.organization_id
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists asset_lists_block_org_reassignment on public.asset_lists;
create trigger asset_lists_block_org_reassignment
  before update on public.asset_lists
  for each row
  execute function public.asset_lists_block_org_reassignment();

-- -----------------------------------------------------------------------------
-- asset_list_items
-- -----------------------------------------------------------------------------
--
-- These policies already reach the parent list through an EXISTS, and a
-- subquery inside a policy is itself subject to the referenced table's RLS, so
-- tightening asset_lists above already tightens these transitively. The gate is
-- nonetheless written out explicitly: transitive protection is correct until
-- someone adds a SECURITY DEFINER helper or a permissive policy upstream, and
-- then it fails silently and everywhere at once.

alter table public.asset_list_items enable row level security;

drop policy if exists "Users can read list items for accessible lists" on public.asset_list_items;
create policy "List items are read with the list, inside the org"
  on public.asset_list_items
  for select
  to authenticated
  using (
    exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_items.list_id
        and (l.created_by = auth.uid() or public.user_has_list_collaboration(l.id))
        and public.list_org_gate(l.organization_id, l.created_by)
    )
  );

drop policy if exists "Users can add items to lists they have write access to" on public.asset_list_items;
create policy "List items are added by a writer, inside the org"
  on public.asset_list_items
  for insert
  to authenticated
  with check (
    -- added_by is pinned to the caller. The previous policy left it free, so a
    -- writer could attribute their own insertion to a colleague -- which is an
    -- audit-trail problem, not an access one, but it is a line in a record a
    -- portfolio manager may later be asked to stand behind.
    added_by = auth.uid()
    and exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_items.list_id
        and (
          l.created_by = auth.uid()
          or exists (
            select 1 from public.asset_list_collaborations c
            where c.list_id = l.id and c.user_id = auth.uid() and c.permission = 'write'
          )
        )
        and public.list_org_gate(l.organization_id, l.created_by)
    )
  );

drop policy if exists "List item notes are edited by their author, or by anyone on a m" on public.asset_list_items;
create policy "List items are edited by a writer, inside the org"
  on public.asset_list_items
  for update
  to authenticated
  using (
    exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_items.list_id
        and (
          l.created_by = auth.uid()
          or exists (
            select 1 from public.asset_list_collaborations c
            where c.list_id = l.id and c.user_id = auth.uid() and c.permission = 'write'
          )
        )
        and (l.list_type = 'mutual' or asset_list_items.added_by = auth.uid())
        and public.list_org_gate(l.organization_id, l.created_by)
    )
  )
  with check (
    exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_items.list_id
        and (
          l.created_by = auth.uid()
          or exists (
            select 1 from public.asset_list_collaborations c
            where c.list_id = l.id and c.user_id = auth.uid() and c.permission = 'write'
          )
        )
        and (l.list_type = 'mutual' or asset_list_items.added_by = auth.uid())
        and public.list_org_gate(l.organization_id, l.created_by)
    )
  );

drop policy if exists "List items are removed by their author, or by anyone on a mutua" on public.asset_list_items;
create policy "List items are removed by a writer, inside the org"
  on public.asset_list_items
  for delete
  to authenticated
  using (
    exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_items.list_id
        and (
          l.created_by = auth.uid()
          or exists (
            select 1 from public.asset_list_collaborations c
            where c.list_id = l.id and c.user_id = auth.uid() and c.permission = 'write'
          )
        )
        and (l.list_type = 'mutual' or asset_list_items.added_by = auth.uid())
        and public.list_org_gate(l.organization_id, l.created_by)
    )
  );

-- -----------------------------------------------------------------------------
-- asset_list_collaborations
-- -----------------------------------------------------------------------------
--
-- The single ALL policy is replaced by four, because ALL cannot say different
-- things about reading and writing, and here it must: a collaborator may see
-- their own row, but only the owner may create, change or remove one.

alter table public.asset_list_collaborations enable row level security;

drop policy if exists "List owners can manage all collaboration records" on public.asset_list_collaborations;
drop policy if exists "Users can view their own collaborations" on public.asset_list_collaborations;

create policy "A collaboration is read by its subject or the list owner"
  on public.asset_list_collaborations
  for select
  to authenticated
  using (
    user_id = auth.uid()
    or exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_collaborations.list_id
        and l.created_by = auth.uid()
        and public.list_org_gate(l.organization_id, l.created_by)
    )
  );

create policy "A collaboration is created by the list owner, within the org"
  on public.asset_list_collaborations
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_collaborations.list_id
        and l.created_by = auth.uid()
        and public.list_org_gate(l.organization_id, l.created_by)
        and (
          case
            -- An organization-scoped list may be shared only inside that
            -- organization. This is the clause the old policy was missing: it
            -- constrained the LIST and never the TARGET USER.
            when l.organization_id is not null then
              public.user_is_active_member_of_org(
                asset_list_collaborations.user_id, l.organization_id)
            -- A personal list may be shared only with someone already inside
            -- one of the owner's firms, so it cannot become a bridge between
            -- two of them.
            else public.users_share_active_org(l.created_by, asset_list_collaborations.user_id)
          end
        )
    )
  );

create policy "A collaboration is changed only by the list owner"
  on public.asset_list_collaborations
  for update
  to authenticated
  using (
    exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_collaborations.list_id
        and l.created_by = auth.uid()
        and public.list_org_gate(l.organization_id, l.created_by)
    )
  )
  with check (
    -- Both halves matter. USING stops a collaborator editing the row at all,
    -- which is what blocks self-escalation from 'read' to 'write'. WITH CHECK
    -- stops an owner retargeting the row at an outsider, which would otherwise
    -- walk straight around the INSERT policy above.
    exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_collaborations.list_id
        and l.created_by = auth.uid()
        and public.list_org_gate(l.organization_id, l.created_by)
        and (
          case
            when l.organization_id is not null then
              public.user_is_active_member_of_org(
                asset_list_collaborations.user_id, l.organization_id)
            else public.users_share_active_org(l.created_by, asset_list_collaborations.user_id)
          end
        )
    )
  );

create policy "A collaboration is removed by the list owner or its subject"
  on public.asset_list_collaborations
  for delete
  to authenticated
  using (
    -- The subject may always walk away from a share. Declining access is not
    -- an escalation, and refusing it would mean a user cannot remove someone
    -- else's list from their own workspace.
    user_id = auth.uid()
    or exists (
      select 1 from public.asset_lists l
      where l.id = asset_list_collaborations.list_id
        and l.created_by = auth.uid()
        and public.list_org_gate(l.organization_id, l.created_by)
    )
  );

commit;
