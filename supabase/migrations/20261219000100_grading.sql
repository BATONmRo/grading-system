begin;

create schema grading_private;
revoke all on schema grading_private from public, anon, authenticated;

create table grading_private.teacher (
  issuer text not null,
  subject text not null,
  primary key (issuer, subject)
);

create table grading_private.revision (
  singleton boolean primary key default true check (singleton),
  version bigint not null default 0,
  updated_at timestamptz
);
insert into grading_private.revision default values;

create table grading_private.team (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120)
);

create table grading_private.student (
  id uuid primary key default gen_random_uuid(),
  external_id text not null unique check (char_length(btrim(external_id)) between 1 and 160),
  name text not null check (char_length(btrim(name)) between 1 and 240),
  code text not null unique default upper(left(replace(gen_random_uuid()::text, '-', ''), 12)),
  team_id uuid references grading_private.team (id)
);
create index on grading_private.student (team_id);

create table grading_private.stage (
  team_id uuid references grading_private.team (id),
  stage_id text check (stage_id in ('s1', 's2', 's3', 's4', 's5', 's6', 'equator', 'defense')),
  criteria jsonb not null,
  comment text not null,
  primary key (team_id, stage_id)
);

create table grading_private.stage_member (
  team_id uuid not null,
  stage_id text not null,
  student_id uuid references grading_private.student (id),
  score integer check (score between 0 and 5),
  absent boolean not null default false check (not absent or score is not distinct from 0),
  primary key (stage_id, student_id),
  foreign key (team_id, stage_id) references grading_private.stage on delete cascade
);
create index on grading_private.stage_member (team_id, stage_id);
create index on grading_private.stage_member (student_id);

alter table grading_private.teacher enable row level security;
alter table grading_private.revision enable row level security;
alter table grading_private.team enable row level security;
alter table grading_private.student enable row level security;
alter table grading_private.stage enable row level security;
alter table grading_private.stage_member enable row level security;
revoke all on all tables in schema grading_private from public, anon, authenticated;

create function grading_private.is_teacher() returns boolean
language sql stable set search_path = ''
as $$
  with session as (
    select nullif(current_setting('request.jwt.claims', true), '')::jsonb as claims
  )
  select exists (
    select 1 from grading_private.teacher, session
    where issuer = claims->>'iss' and subject = claims->>'sub'
      and claims->>'role' = 'authenticated'
  );
$$;

create function grading_private.require_teacher() returns void
language plpgsql set search_path = ''
as $$
begin
  if not grading_private.is_teacher() then
    raise exception 'Teacher required' using errcode = '42501';
  end if;
end;
$$;

create function grading_private.begin_change(expected_version bigint) returns void
language plpgsql set search_path = ''
as $$
declare actual_version bigint;
begin
  perform grading_private.require_teacher();
  select version into actual_version from grading_private.revision where singleton for update;
  if expected_version is distinct from actual_version then
    raise exception 'Journal version conflict' using errcode = '40001';
  end if;
end;
$$;

create function grading_private.finish_change() returns void
language sql set search_path = ''
as $$
  update grading_private.revision
  set version = version + 1, updated_at = clock_timestamp()
  where singleton;
$$;

create function grading_private.journal() returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'version', (select version from grading_private.revision where singleton),
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'externalId', external_id, 'name', name, 'code', code
      ) order by name, id) from grading_private.student
    ), '[]'::jsonb),
    'teams', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name,
        'memberIds', coalesce((
          select jsonb_agg(s.id order by s.name, s.id)
          from grading_private.student s where s.team_id = t.id
        ), '[]'::jsonb)
      ) order by t.name, t.id)
      from grading_private.team t
      where exists (select 1 from grading_private.student s where s.team_id = t.id)
         or exists (select 1 from grading_private.stage g where g.team_id = t.id)
    ), '[]'::jsonb),
    'stages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'teamId', g.team_id, 'stageId', g.stage_id, 'criteria', g.criteria, 'comment', g.comment,
        'memberIds', (
          select jsonb_agg(m.student_id order by m.student_id)
          from grading_private.stage_member m where (m.team_id, m.stage_id) = (g.team_id, g.stage_id)
        ),
        'personal', coalesce((
          select jsonb_agg(jsonb_build_object(
            'studentId', m.student_id, 'score', m.score, 'absent', m.absent
          ) order by m.student_id)
          from grading_private.stage_member m
          where (m.team_id, m.stage_id) = (g.team_id, g.stage_id) and g.stage_id like 's%'
        ), '[]'::jsonb)
      ) order by g.stage_id, g.team_id)
      from grading_private.stage g
    ), '[]'::jsonb)
  );
$$;

create function public.grading_is_teacher() returns boolean
language sql stable security definer set search_path = ''
as $$ select grading_private.is_teacher() $$;

create function public.grading_journal() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform grading_private.require_teacher();
  return grading_private.journal();
end;
$$;

create function public.grading_progress() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'updatedAt', (select to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                  from grading_private.revision where singleton),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', s.code, 'teamName', t.name,
        'stages', coalesce((
          select jsonb_agg(jsonb_build_object(
            'stageId', g.stage_id, 'criteria', g.criteria, 'personalScore', m.score
          ) order by g.stage_id)
          from grading_private.stage_member m
          join grading_private.stage g using (team_id, stage_id)
          where m.student_id = s.id
            and (g.stage_id like 's%' or g.criteria->'confirmed' = 'true'::jsonb)
        ), '[]'::jsonb)
      ) order by t.name, s.code)
      from grading_private.student s left join grading_private.team t on t.id = s.team_id
    ), '[]'::jsonb)
  );
$$;

create function public.grading_import_students(expected_version bigint, rows jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform grading_private.begin_change(expected_version);
  if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows) = 0 then
    raise exception 'Expected a non-empty student list' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(rows) r
    where jsonb_typeof(r->'externalId') is distinct from 'string'
       or jsonb_typeof(r->'name') is distinct from 'string'
  ) then
    raise exception 'Invalid student' using errcode = '22023';
  end if;

  insert into grading_private.student (external_id, name)
  select btrim(r->>'externalId'), btrim(r->>'name') from jsonb_array_elements(rows) r
  on conflict (external_id) do update set name = excluded.name;
  perform grading_private.finish_change();
  return grading_private.journal();
end;
$$;

create function public.grading_save_team(
  expected_version bigint, target_id uuid, team_name text, member_ids uuid[]
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare saved_team uuid;
begin
  perform grading_private.begin_change(expected_version);
  if coalesce(cardinality(member_ids), 0) not between 1 and 3
     or (select count(*) from grading_private.student where id = any(member_ids)) <> cardinality(member_ids) then
    raise exception 'A team needs one to three distinct students' using errcode = '22023';
  end if;

  if target_id is null then
    insert into grading_private.team (name) values (btrim(team_name)) returning id into saved_team;
  else
    update grading_private.team set name = btrim(team_name)
    where id = target_id returning id into saved_team;
    if not found then
      raise exception 'Unknown team' using errcode = '22023';
    end if;
  end if;

  update grading_private.student set team_id = null
  where team_id = saved_team and id <> all(member_ids);
  update grading_private.student set team_id = saved_team where id = any(member_ids);

  perform grading_private.finish_change();
  return grading_private.journal();
end;
$$;

-- Rebuild the public criteria object from validated, known keys.
create function grading_private.sanitize_criteria(stage_key text, data jsonb) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare responses jsonb := data->'responses';
declare conclusion jsonb := data->'conclusion';
declare checks jsonb := data->'checks';
declare confirmed jsonb := data->'confirmed';
begin
  if stage_key in ('s1', 's2', 's3', 's4', 's5', 's6') then
    if data->>'kind' is distinct from 'sprint'
       or responses is null or responses not in ('null', '0', '1', '2', '3', '4', '5')
       or jsonb_typeof(conclusion) is distinct from 'boolean'
       or (responses in ('null', '0') and conclusion = 'true'::jsonb) then
      raise exception 'Invalid sprint criteria' using errcode = '22023';
    end if;
    return jsonb_build_object('kind', 'sprint', 'responses', responses, 'conclusion', conclusion);
  end if;

  if data->>'kind' is distinct from stage_key or jsonb_typeof(confirmed) is distinct from 'boolean'
     or jsonb_typeof(checks) is distinct from 'array'
     or jsonb_array_length(checks) <> (case when stage_key = 'equator' then 7 else 8 end)
     or exists (select 1 from jsonb_array_elements(checks) v where jsonb_typeof(v) <> 'boolean') then
    raise exception 'Invalid checklist' using errcode = '22023';
  end if;
  return jsonb_build_object('kind', stage_key, 'checks', checks, 'confirmed', confirmed);
end;
$$;

create function public.grading_save_stages(expected_version bigint, changes jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  card jsonb;
  team_key uuid;
  stage_key text;
  ids uuid[];
  individual jsonb;
  criteria jsonb;
begin
  perform grading_private.begin_change(expected_version);
  if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes) = 0 then
    raise exception 'Expected at least one stage' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(changes) c
    group by (c->>'teamId')::uuid, c->>'stageId' having count(*) > 1
  ) then
    raise exception 'Repeated stage' using errcode = '22023';
  end if;

  for card in select value from jsonb_array_elements(changes) loop
    team_key := (card->>'teamId')::uuid;
    stage_key := card->>'stageId';
    individual := card->'personal';
    if stage_key is null or stage_key not in ('s1', 's2', 's3', 's4', 's5', 's6', 'equator', 'defense')
       or not exists (select 1 from grading_private.team where id = team_key)
       or jsonb_typeof(card->'memberIds') is distinct from 'array'
       or jsonb_typeof(individual) is distinct from 'array'
       or jsonb_typeof(card->'comment') is distinct from 'string' then
      raise exception 'Invalid stage' using errcode = '22023';
    end if;
    ids := array(select member::uuid from jsonb_array_elements_text(card->'memberIds') member order by 1);
    if cardinality(ids) > 3
       or (select count(*) from grading_private.student where id = any(ids)) <> cardinality(ids) then
      raise exception 'Invalid stage roster' using errcode = '22023';
    end if;

    if not exists (
      select 1 from grading_private.stage g where (g.team_id, g.stage_id) = (team_key, stage_key)
    ) and (cardinality(ids) = 0 or ids <> array(
      select id from grading_private.student where team_id = team_key order by id
    )) then
      raise exception 'New stage roster must match the current team' using errcode = '22023';
    end if;
    perform grading_private.sanitize_criteria(stage_key, card->'criteria');
    if stage_key like 's%' then
      if ids is distinct from array(
        select (p->>'studentId')::uuid from jsonb_array_elements(individual) p order by 1
      ) or exists (
        select 1 from jsonb_array_elements(individual) p
        where p->'score' is null or p->'score' not in ('null', '0', '1', '2', '3', '4', '5')
           or jsonb_typeof(p->'absent') is distinct from 'boolean'
           or (p->'absent' = 'true'::jsonb and p->'score' <> '0'::jsonb)
      ) then
        raise exception 'Invalid individual assessment' using errcode = '22023';
      end if;
    elsif jsonb_array_length(individual) <> 0 then
      raise exception 'Individual scores apply only to sprints' using errcode = '22023';
    end if;
  end loop;

  -- Clear changed snapshots before inserting replacements so moving a student
  -- between two graded teams works independently of input order.
  delete from grading_private.stage g
  using jsonb_array_elements(changes) c
  where (g.team_id, g.stage_id) = ((c->>'teamId')::uuid, c->>'stageId');

  for card in select value from jsonb_array_elements(changes) loop
    if jsonb_array_length(card->'memberIds') = 0 then continue; end if;
    team_key := (card->>'teamId')::uuid;
    stage_key := card->>'stageId';
    criteria := grading_private.sanitize_criteria(stage_key, card->'criteria');
    insert into grading_private.stage (team_id, stage_id, criteria, comment)
    values (team_key, stage_key, criteria, card->>'comment');

    insert into grading_private.stage_member (team_id, stage_id, student_id, score, absent)
    select team_key, stage_key, member::uuid, (p.value->>'score')::integer,
           coalesce((p.value->>'absent')::boolean, false)
    from jsonb_array_elements_text(card->'memberIds') member
    left join lateral (
      select value from jsonb_array_elements(card->'personal')
      where (value->>'studentId')::uuid = member::uuid
    ) p on true;
  end loop;

  perform grading_private.finish_change();
  return grading_private.journal();
end;
$$;

revoke all on all functions in schema grading_private from public, anon, authenticated;
revoke all on function public.grading_progress() from public, anon, authenticated;
revoke all on function public.grading_is_teacher(), public.grading_journal(),
  public.grading_import_students(bigint, jsonb), public.grading_save_team(bigint, uuid, text, uuid[]),
  public.grading_save_stages(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.grading_progress() to anon, authenticated;
grant execute on function public.grading_is_teacher(), public.grading_journal(),
  public.grading_import_students(bigint, jsonb), public.grading_save_team(bigint, uuid, text, uuid[]),
  public.grading_save_stages(bigint, jsonb) to authenticated;

commit;
