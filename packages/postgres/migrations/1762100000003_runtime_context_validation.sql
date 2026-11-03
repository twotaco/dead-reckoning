-- Up Migration

CREATE OR REPLACE FUNCTION app.validate_runtime_context()
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  context_organization_id uuid := app.context_uuid('app.organization_id');
  context_principal_type text := app.current_principal_type();
  claimed_role text := NULLIF(
    pg_catalog.btrim(pg_catalog.current_setting('app.organization_role', true)),
    ''
  );
  environment_scope jsonb;
  environment_text text;
  environment_id uuid;
BEGIN
  IF context_organization_id IS NULL
    OR context_principal_type IS NULL
    OR app.current_operation() IS NULL
    OR NOT app.principal_has_organization_scope(context_organization_id)
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  BEGIN
    environment_scope := pg_catalog.current_setting('app.environment_ids', true)::jsonb;
  EXCEPTION
    WHEN OTHERS THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
  END;

  IF pg_catalog.jsonb_typeof(environment_scope) <> 'array'
    OR pg_catalog.jsonb_array_length(environment_scope) = 0
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  IF context_principal_type = 'interactive_user' THEN
    IF claimed_role NOT IN ('administrator', 'operator', 'observer')
      OR NOT EXISTS (
        SELECT 1
        FROM app.membership AS membership
        WHERE membership.organization_id = context_organization_id
          AND membership.user_id = app.context_uuid('app.principal_id')
          AND membership.status = 'active'
          AND membership.role = claimed_role
      )
    THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;
  ELSIF claimed_role IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  FOR environment_text IN
    SELECT scope.value
    FROM pg_catalog.jsonb_array_elements_text(environment_scope) AS scope(value)
  LOOP
    BEGIN
      environment_id := environment_text::uuid;
    EXCEPTION
      WHEN invalid_text_representation THEN
        RAISE EXCEPTION USING
          ERRCODE = '42501',
          MESSAGE = 'runtime context validation failed';
    END;

    IF NOT app.principal_has_environment_scope(
      context_organization_id,
      environment_id
    ) THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;
  END LOOP;

  IF context_principal_type = 'environment_gateway'
    AND pg_catalog.jsonb_array_length(environment_scope) <> 1
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.validate_runtime_context() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.validate_runtime_context() TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.validate_runtime_context();
