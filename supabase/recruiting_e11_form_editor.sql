-- Recruiting form editor (experiment, E11).
--
-- MUST BE APPLIED BEFORE DEPLOYING the platform change that adds /recruiting/questions/edit and
-- PUT /api/recruiting/cycles/[cycleId]/form (the route calls recruiting_publish_form_version).
-- Apply after supabase/recruiting.sql and recruiting_e0_form_v2.sql; it does not depend on
-- recruiting_e4_mail.sql or recruiting_e9_golive.sql. Idempotent (safe to re-run). Adds no tables and
-- changes no data.
--
-- Board Members (capability `edit_templates`) publish an edited copy of a semester's application
-- form as a NEW recruiting_form_versions row (published versions stay immutable) and point the
-- semester at it, only while the semester has no applications. Editor versions are numbered from
-- 100 so they never collide with hand-written seeds (form-v1.json, form-v2.json, ...), which
-- getCycleFormDefinition() serves from code before it reads the database.
--
-- recruiting_check_form_definition mirrors validateFormDefinition (lib/recruiting/formSchema.ts):
-- it only accepts definitions the website renderer and recruiting_prepare_application already
-- understand, and it keeps every core question (maps_to other than 'answers') of the version being
-- edited unchanged except for its wording. New questions must be string-valued (short_text,
-- long_text, select, url, email) because recruiting_prepare_application keeps only string answers in
-- recruiting_applications.answers. tests/recruiting-form-editor.spec.ts checks the lists below
-- against the TypeScript constants; tests/recruiting-database.mjs runs the functions.
--
-- Roll back a semester (while it still has no applications) by pointing it at the previous version:
--   update public.recruiting_cycles set form_version = <previous> where id = '<cycle id>';
-- See docs/recruiting/form-editor.md.

begin;

-- Returns null when p_definition is acceptable, else {ok:false, error:'invalid_payload', field, reason}.
-- p_base: the definition currently used by the semester (its core questions are protected).
create or replace function public.recruiting_check_form_definition(p_base jsonb, p_definition jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare
  v_steps constant text[] := array['about_you','studies','your_story','departments','cv_consent'];
  v_types constant text[] := array['short_text','long_text','email','url','select','yes_no','checkbox','number','rating_group','file','consent'];
  v_new_types constant text[] := array['short_text','long_text','select','url','email'];
  v_text_types constant text[] := array['short_text','long_text','email','url'];
  v_show_if_types constant text[] := array['yes_no','checkbox','select'];
  v_editable constant text[] := array['label','help','placeholder','checkboxLabel','suggestions','step'];
  v_required_maps constant text[] := array['full_name','email','cv_path','privacy_consent_at'];
  f jsonb; b jsonb; v_source jsonb; v_options jsonb; v_key text; v_type text; v_map text; v_step integer;
  v_last_step integer := 1; v_seen jsonb := '{}'::jsonb; v_maps text[] := '{}';
begin
  if p_definition is null or jsonb_typeof(p_definition) <> 'object' then
    return public.recruiting_error('invalid_payload', 'definition', 'type');
  end if;
  if jsonb_typeof(p_definition->'title') is distinct from 'string'
     or char_length(btrim(p_definition->>'title')) not between 1 and 120 then
    return public.recruiting_error('invalid_payload', 'title', 'invalid');
  end if;

  -- Steps: the website's five step keys, in order, each with a title.
  if jsonb_typeof(p_definition->'steps') is distinct from 'array'
     or (select array_agg(s.value->>'key' order by s.ordinality) from jsonb_array_elements(p_definition->'steps') with ordinality s)
        is distinct from v_steps then
    return public.recruiting_error('invalid_payload', 'steps', 'fixed');
  end if;
  if exists (select 1 from jsonb_array_elements(p_definition->'steps') s
             where jsonb_typeof(s.value->'title') is distinct from 'string' or char_length(btrim(s.value->>'title')) not between 1 and 80) then
    return public.recruiting_error('invalid_payload', 'steps', 'title');
  end if;

  if jsonb_typeof(p_definition->'fields') is distinct from 'array' or jsonb_array_length(p_definition->'fields') not between 1 and 80 then
    return public.recruiting_error('invalid_payload', 'fields', 'count');
  end if;

  for f in select value from jsonb_array_elements(p_definition->'fields') loop
    if jsonb_typeof(f) <> 'object' then return public.recruiting_error('invalid_payload', 'fields', 'type'); end if;
    v_key := f->>'key'; v_type := f->>'type'; v_map := f->>'maps_to';
    if jsonb_typeof(f->'key') is distinct from 'string' or v_key !~ '^[a-z][a-z0-9_]{1,62}$' or v_seen ? v_key then
      return public.recruiting_error('invalid_payload', coalesce(v_key, 'fields'), 'key');
    end if;
    if jsonb_typeof(f->'type') is distinct from 'string' or not (v_type = any(v_types)) then
      return public.recruiting_error('invalid_payload', v_key, 'type');
    end if;
    -- Questions are listed step by step (the website and recruiting_prepare_application read in order).
    v_step := array_position(v_steps, f->>'step');
    if v_step is null or v_step < v_last_step then return public.recruiting_error('invalid_payload', v_key, 'step'); end if;
    v_last_step := v_step;
    if jsonb_typeof(f->'label') is distinct from 'string' or char_length(btrim(f->>'label')) not between 1 and 500 then
      return public.recruiting_error('invalid_payload', v_key, 'label');
    end if;
    if coalesce(jsonb_typeof(f->'help'), 'null') not in ('string', 'null') or char_length(coalesce(f->>'help', '')) > 1000 then
      return public.recruiting_error('invalid_payload', v_key, 'help');
    end if;
    if jsonb_typeof(f->'required') is distinct from 'boolean' then return public.recruiting_error('invalid_payload', v_key, 'required'); end if;
    if jsonb_typeof(f->'maps_to') is distinct from 'string' or btrim(v_map) = '' then
      return public.recruiting_error('invalid_payload', v_key, 'maps_to');
    end if;
    if v_map <> 'answers' then
      if v_map = any(v_maps) then return public.recruiting_error('invalid_payload', v_key, 'maps_to'); end if;
      v_maps := v_maps || v_map;
    end if;

    -- The numeric properties recruiting_prepare_application casts.
    if f ? 'maxLength' and (not (v_type = any(v_text_types)) or jsonb_typeof(f->'maxLength') <> 'number'
        or (f->>'maxLength')::numeric <> trunc((f->>'maxLength')::numeric) or (f->>'maxLength')::numeric not between 1 and 10000) then
      return public.recruiting_error('invalid_payload', v_key, 'maxLength');
    end if;
    if (f ? 'min' and (v_type not in ('number','rating_group') or jsonb_typeof(f->'min') <> 'number'))
       or (f ? 'max' and (v_type not in ('number','rating_group') or jsonb_typeof(f->'max') <> 'number'))
       or (v_type = 'rating_group' and not (f ? 'min' and f ? 'max')) then
      return public.recruiting_error('invalid_payload', v_key, 'range');
    end if;
    -- Texts the website renders as-is.
    if (f ? 'placeholder' and jsonb_typeof(f->'placeholder') <> 'string')
       or (f ? 'checkboxLabel' and jsonb_typeof(f->'checkboxLabel') <> 'string')
       or (f ? 'suggestions' and (jsonb_typeof(f->'suggestions') <> 'array' or exists (
             select 1 from jsonb_array_elements(f->'suggestions') s where jsonb_typeof(s.value) <> 'string'))) then
      return public.recruiting_error('invalid_payload', v_key, 'text');
    end if;

    v_options := f->'options';
    if v_type in ('select', 'rating_group') then
      if jsonb_typeof(v_options) is distinct from 'array'
         or jsonb_array_length(v_options) not between (case when v_type = 'select' then 2 else 1 end) and 50
         or exists (select 1 from jsonb_array_elements(v_options) o
                    where jsonb_typeof(o.value->'value') is distinct from 'string' or jsonb_typeof(o.value->'label') is distinct from 'string'
                       or char_length(btrim(o.value->>'value')) not between 1 and 100 or char_length(btrim(o.value->>'label')) not between 1 and 200)
         or (select count(distinct o.value->>'value') from jsonb_array_elements(v_options) o) <> jsonb_array_length(v_options) then
        return public.recruiting_error('invalid_payload', v_key, 'options');
      end if;
    elsif f ? 'options' then
      return public.recruiting_error('invalid_payload', v_key, 'options');
    end if;

    -- Conditions point at an earlier yes/no, checkbox or single-choice question with a valid answer.
    if f ? 'showIf' then
      v_source := case when jsonb_typeof(f->'showIf') = 'object' then v_seen -> (f->'showIf'->>'field') end;
      if v_source is null or not ((v_source->>'type') = any(v_show_if_types))
         or (v_source->>'type' = 'select' and not exists (
               select 1 from jsonb_array_elements(v_source->'options') o where o.value->'value' = f->'showIf'->'equals'))
         or (v_source->>'type' <> 'select' and jsonb_typeof(f->'showIf'->'equals') is distinct from 'boolean') then
        return public.recruiting_error('invalid_payload', v_key, 'showIf');
      end if;
    end if;

    -- Answers stored in `answers` must be strings (recruiting_prepare_application drops the rest).
    if v_map = 'answers' then
      if not (v_type = any(v_new_types)) then return public.recruiting_error('invalid_payload', v_key, 'type'); end if;
      if v_type = any(v_text_types) and not f ? 'maxLength' then return public.recruiting_error('invalid_payload', v_key, 'maxLength'); end if;
    end if;
    v_seen := v_seen || jsonb_build_object(v_key, f);
  end loop;

  if exists (select 1 from unnest(v_steps) s(key)
             where not exists (select 1 from jsonb_array_elements(p_definition->'fields') x where x.value->>'step' = s.key)) then
    return public.recruiting_error('invalid_payload', 'steps', 'empty');
  end if;
  if not (v_required_maps <@ v_maps) then return public.recruiting_error('invalid_payload', 'fields', 'missing_core'); end if;

  -- Core questions of the version being edited: only the wording may change.
  if p_base is not null and jsonb_typeof(p_base->'fields') = 'array' then
    for b in select value from jsonb_array_elements(p_base->'fields') where value->>'maps_to' is distinct from 'answers' loop
      f := v_seen -> (b->>'key');
      if f is null then return public.recruiting_error('invalid_payload', b->>'key', 'core_removed'); end if;
      if (f - v_editable - 'options') is distinct from (b - v_editable - 'options')
         or jsonb_path_query_array(f, '$.options[*].value') is distinct from jsonb_path_query_array(b, '$.options[*].value') then
        return public.recruiting_error('invalid_payload', b->>'key', 'core_locked');
      end if;
    end loop;
    for f in select value from jsonb_array_elements(p_definition->'fields') where value->>'maps_to' <> 'answers' loop
      if not exists (select 1 from jsonb_array_elements(p_base->'fields') x
                     where x.value->>'key' = f->>'key' and x.value->>'maps_to' = f->>'maps_to') then
        return public.recruiting_error('invalid_payload', f->>'key', 'maps_to');
      end if;
    end loop;
  end if;
  return null;
end $$;

-- Publishes p_definition as a new form version for one semester and points the semester at it.
-- p_base_version is the version the editor started from (optimistic concurrency).
-- Returns {ok:true, version, cycle} or {ok:false, error: forbidden | not_found | conflict |
-- form_frozen | invalid_payload, field?, reason?}.
create or replace function public.recruiting_publish_form_version(
  p_actor_member_id bigint, p_cycle_id text, p_base_version integer, p_definition jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_cycle public.recruiting_cycles; v_base jsonb; v_error jsonb; v_version integer;
begin
  if not public.recruiting_member_can(p_actor_member_id, 'edit_templates') then return public.recruiting_error('forbidden'); end if;
  if not exists (select 1 from public.recruiting_cycles where id = p_cycle_id) then return public.recruiting_error('not_found'); end if;

  -- Hold back new submissions until this transaction ends (SHARE conflicts with INSERT's ROW
  -- EXCLUSIVE), then make sure there are none: questions are frozen once applications exist.
  -- The table lock comes before the cycle row lock; NO KEY UPDATE does not block the foreign-key
  -- check of a concurrent insert.
  lock table public.recruiting_applications in share mode;
  select * into v_cycle from public.recruiting_cycles where id = p_cycle_id for no key update;
  if p_base_version is null or v_cycle.form_version <> p_base_version then
    return public.recruiting_error('conflict', 'base_version') || jsonb_build_object('form_version', v_cycle.form_version);
  end if;
  if exists (select 1 from public.recruiting_applications where cycle_id = p_cycle_id) then
    return public.recruiting_error('form_frozen');
  end if;

  select definition into v_base from public.recruiting_form_versions where version = v_cycle.form_version;
  v_error := public.recruiting_check_form_definition(v_base, p_definition);
  if v_error is not null then return v_error; end if;

  lock table public.recruiting_form_versions in share row exclusive mode;
  select greatest(coalesce(max(version), 0) + 1, 100) into v_version from public.recruiting_form_versions;
  insert into public.recruiting_form_versions(version, definition)
    values (v_version, p_definition || jsonb_build_object('version', v_version));
  update public.recruiting_cycles set form_version = v_version where id = p_cycle_id returning * into v_cycle;
  insert into public.recruiting_events(cycle_id, actor_member_id, type, payload)
    values (p_cycle_id, p_actor_member_id, 'form_version_published',
      jsonb_build_object('from_version', p_base_version, 'to_version', v_version));
  return jsonb_build_object('ok', true, 'version', v_version, 'cycle', to_jsonb(v_cycle));
end $$;

-- Service role only, like every platform RPC (the route re-checks the actor first).
revoke all on function public.recruiting_check_form_definition(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.recruiting_check_form_definition(jsonb, jsonb) to service_role;
revoke all on function public.recruiting_publish_form_version(bigint, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.recruiting_publish_form_version(bigint, text, integer, jsonb) to service_role;

commit;
