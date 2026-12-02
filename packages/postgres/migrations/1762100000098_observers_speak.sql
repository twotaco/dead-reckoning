-- Up Migration
-- Every member of a World may speak in its Channel and show a picture, an Observer too (World Management, Judges'
-- account). An Observer still changes nothing else: approving actions, reviewing episodes and setup stay with the
-- roles that had them, and an Observer's line never approves a Mate's proposal (that stays with administrators and
-- operators in app.propose_device_action).
ALTER POLICY channel_message_insert ON app.channel_message
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.current_principal_type() = 'background_agent'
        AND sender_kind IN ('mate', 'director', 'card')
        AND app.operation_is('character_write'))
      OR (sender_kind = 'member'
        AND sender_user_id = app.context_uuid('app.principal_id')
        AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator', 'observer'])
        AND app.operation_is('channel_speak'))
    )
  );

ALTER POLICY media_object_insert_member ON app.media_object
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator', 'observer'])
    AND app.operation_is('channel_speak')
    AND media_kind = 'still' AND mime_type = 'image/jpeg' AND status = 'available'
    AND uploaded_by_user_id = app.context_uuid('app.principal_id')
  );

-- Down Migration
ALTER POLICY channel_message_insert ON app.channel_message
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.current_principal_type() = 'background_agent'
        AND sender_kind IN ('mate', 'director', 'card')
        AND app.operation_is('character_write'))
      OR (sender_kind = 'member'
        AND sender_user_id = app.context_uuid('app.principal_id')
        AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator'])
        AND app.operation_is('channel_speak'))
    )
  );

ALTER POLICY media_object_insert_member ON app.media_object
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator'])
    AND app.operation_is('channel_speak')
    AND media_kind = 'still' AND mime_type = 'image/jpeg' AND status = 'available'
    AND uploaded_by_user_id = app.context_uuid('app.principal_id')
  );
