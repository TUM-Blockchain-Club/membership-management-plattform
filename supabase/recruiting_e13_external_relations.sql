begin;

set local lock_timeout = '5s';

create or replace function public.recruiting_prepare_application(p_definition jsonb, p_payload jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  f jsonb; v_key text; v_type text; v_raw jsonb; v_value jsonb; v_dep jsonb; v_str text; v_num numeric;
  v_clean jsonb := '{}'::jsonb; v_row jsonb := '{}'::jsonb; v_answers jsonb := '{}'::jsonb;
  v_ratings jsonb; v_option text; v_rating jsonb; v_map text; v_required boolean;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return public.recruiting_error('invalid_field', 'payload', 'type');
  end if;
  for f in select value from jsonb_array_elements(p_definition->'fields') loop
    v_key := f->>'key'; v_type := f->>'type'; v_required := coalesce((f->>'required')::boolean, false);
    continue when v_type = 'file';
    if jsonb_typeof(f->'showIf') = 'object' then
      v_dep := v_clean -> (f->'showIf'->>'field');
      if v_dep is null or jsonb_typeof(v_dep) = 'null' or v_dep <> f->'showIf'->'equals' then
        v_clean := v_clean || jsonb_build_object(v_key, null);
        continue;
      end if;
    end if;
    v_raw := p_payload -> v_key;
    if f->>'maps_to' = 'department_ratings' and jsonb_typeof(v_raw) = 'object'
       and v_raw ? 'External Affairs'
       and exists (select 1 from jsonb_array_elements(f->'options') o where o->>'value' = 'External Relations') then
      -- A form opened before the rename can still submit its original rating key.
      v_raw := (v_raw - 'External Affairs') || jsonb_build_object(
        'External Relations', coalesce(v_raw->'External Relations', v_raw->'External Affairs'));
    end if;
    if v_raw is null or jsonb_typeof(v_raw) = 'null'
       or (jsonb_typeof(v_raw) = 'string' and public.recruiting_trim(v_raw #>> '{}') = '')
       or v_raw = '{}'::jsonb then
      if v_required then return public.recruiting_error('invalid_field', v_key, 'required'); end if;
      v_clean := v_clean || jsonb_build_object(v_key, null);
      continue;
    end if;

    if v_type in ('short_text','long_text','email','url','select') then
      if jsonb_typeof(v_raw) <> 'string' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      v_str := public.recruiting_trim(v_raw #>> '{}');
      if v_type = 'select' then
        if not exists (select 1 from jsonb_array_elements(f->'options') o where o->>'value' = v_str) then
          return public.recruiting_error('invalid_field', v_key, 'option');
        end if;
      else
        if v_type = 'url' and v_str !~* '^https?://' and v_str ~ '^[^[:space:]/:]+\.[^[:space:]]+$' then
          v_str := 'https://' || v_str;
        end if;
        if f ? 'maxLength' and char_length(v_str) > (f->>'maxLength')::integer then
          return public.recruiting_error('invalid_field', v_key, 'too_long');
        end if;
        if v_type = 'email' and v_str !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
          return public.recruiting_error('invalid_field', v_key, 'format');
        end if;
        if v_type = 'url' and v_str !~* '^https?://[^[:space:]/]+\.[^[:space:]]+$' then
          return public.recruiting_error('invalid_field', v_key, 'format');
        end if;
      end if;
      v_value := to_jsonb(v_str);
    elsif v_type in ('yes_no','checkbox') then
      if jsonb_typeof(v_raw) <> 'boolean' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      v_value := v_raw;
    elsif v_type = 'consent' then
      if jsonb_typeof(v_raw) <> 'boolean' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      if v_raw = 'false'::jsonb then
        return public.recruiting_error('invalid_field', v_key, case when v_required then 'consent' else 'type' end);
      end if;
      v_value := v_raw;
    elsif v_type = 'number' then
      if jsonb_typeof(v_raw) <> 'number' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      v_num := (v_raw #>> '{}')::numeric;
      if v_num <> trunc(v_num) then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      if (f ? 'min' and v_num < (f->>'min')::numeric) or (f ? 'max' and v_num > (f->>'max')::numeric) then
        return public.recruiting_error('invalid_field', v_key, 'range');
      end if;
      v_value := to_jsonb(v_num::bigint);
    elsif v_type = 'rating_group' then
      if jsonb_typeof(v_raw) <> 'object' then return public.recruiting_error('invalid_field', v_key, 'type'); end if;
      if exists (select 1 from jsonb_object_keys(v_raw) k
                 where k not in (select o->>'value' from jsonb_array_elements(f->'options') o)) then
        return public.recruiting_error('invalid_field', v_key, 'option');
      end if;
      v_ratings := '{}'::jsonb;
      for v_option in select o->>'value' from jsonb_array_elements(f->'options') o loop
        v_rating := v_raw -> v_option;
        if v_rating is null or jsonb_typeof(v_rating) = 'null' then
          return public.recruiting_error('invalid_field', v_key, 'required');
        end if;
        if jsonb_typeof(v_rating) <> 'number' or (v_rating #>> '{}')::numeric <> trunc((v_rating #>> '{}')::numeric) then
          return public.recruiting_error('invalid_field', v_key, 'type');
        end if;
        v_num := (v_rating #>> '{}')::numeric;
        if (f ? 'min' and v_num < (f->>'min')::numeric) or (f ? 'max' and v_num > (f->>'max')::numeric) then
          return public.recruiting_error('invalid_field', v_key, 'range');
        end if;
        v_ratings := v_ratings || jsonb_build_object(v_option, v_num::integer);
      end loop;
      v_value := v_ratings;
    else
      return public.recruiting_error('invalid_field', v_key, 'type');
    end if;
    v_clean := v_clean || jsonb_build_object(v_key, v_value);
  end loop;

  for f in select value from jsonb_array_elements(p_definition->'fields') loop
    v_key := f->>'key'; v_map := f->>'maps_to';
    continue when f->>'type' = 'file' or v_map is null;
    v_value := v_clean -> v_key;
    if v_map = 'answers' then
      if jsonb_typeof(v_value) = 'string' then v_answers := v_answers || jsonb_build_object(v_key, v_value); end if;
    elsif v_map = 'privacy_consent_at' then
      v_row := v_row || jsonb_build_object('privacy_consent_at', case when v_value = 'true'::jsonb then now() end);
    elsif v_map = 'department_ratings' then
      v_row := v_row || jsonb_build_object('department_ratings', coalesce(nullif(v_value, 'null'::jsonb), '{}'::jsonb));
    else
      v_row := v_row || jsonb_build_object(v_map, v_value);
    end if;
  end loop;
  v_row := v_row || jsonb_build_object('answers', v_answers);
  if v_row ? 'email' and jsonb_typeof(v_row->'email') = 'string' then
    v_row := v_row || jsonb_build_object('email_normalized', lower(v_row->>'email'));
  end if;
  return jsonb_build_object('ok', true, 'row', v_row, 'values', v_clean);
end $$;

-- Preserve the form version and option order used by existing applications.
update public.recruiting_form_versions as versions
set definition = jsonb_set(versions.definition, '{fields}', (
  select jsonb_agg(
    case when field->>'maps_to' = 'department_ratings' and field->>'type' = 'rating_group'
      then jsonb_set(field, '{options}', (
        select jsonb_agg(
          case when option->>'value' = 'External Affairs'
            then option || jsonb_build_object('value', 'External Relations', 'label', 'External Relations')
            else option
          end order by option_position)
        from jsonb_array_elements(field->'options') with ordinality as options(option, option_position)
      ))
      else field
    end order by field_position)
  from jsonb_array_elements(versions.definition->'fields') with ordinality as fields(field, field_position)
))
where exists (
  select 1
  from jsonb_array_elements(versions.definition->'fields') as fields(field)
  where field->>'maps_to' = 'department_ratings'
    and field->>'type' = 'rating_group'
    and field->'options' @> '[{"value":"External Affairs"}]'::jsonb
);

-- Preserve the score, including a zero rating, and leave applicant answers verbatim.
update public.recruiting_applications
set department_ratings = case when department_ratings ? 'External Affairs'
      then (department_ratings - 'External Affairs') || jsonb_build_object(
        'External Relations', coalesce(department_ratings->'External Relations', department_ratings->'External Affairs'))
      else department_ratings
    end,
    final_department = case when final_department = 'External Affairs' then 'External Relations'
      else final_department
    end
where department_ratings ? 'External Affairs' or final_department = 'External Affairs';

update public.recruiting_events
set payload = payload || (
  select jsonb_object_agg(field, 'External Relations'::text)
  from jsonb_each_text(payload) as tracker(field, department)
  where field in ('department_interviewed_for', 'most_likely_department', 'final_department')
    and department = 'External Affairs'
)
where type = 'imported_tracker_state'
  and 'External Affairs' in (payload->>'department_interviewed_for',
    payload->>'most_likely_department', payload->>'final_department');

commit;
