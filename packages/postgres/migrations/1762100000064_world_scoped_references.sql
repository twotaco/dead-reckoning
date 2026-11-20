-- Up Migration

-- Prove every World's data stays separate, group 3: references stay inside
-- their World. Foreign key checks skip row security, and these keys named only
-- the target's id, so a row written in one Organization or World could point at
-- a row of another. The agent connection keys mattered most: a credential,
-- permission or security event row written under Organization A could name
-- Organization B's connection, and app.lock_agent_authority_snapshot follows
-- connection_id alone.
--
-- Each key below is replaced by one that includes organization_id and, between
-- World rows, environment_id, keeping its delete behavior. The two keys that set
-- null on delete keep their single-column form (PostgreSQL 14 cannot set only
-- one column of a composite key to null) and get a same-World check trigger, in
-- the style of migration 052. No table, column, policy or grant changes.

-- Target keys the scoped references need.
ALTER TABLE app.agent_connection
  ADD CONSTRAINT agent_connection_organization_id_id_key UNIQUE (organization_id, id),
  ADD CONSTRAINT agent_connection_world_id_key UNIQUE (organization_id, environment_id, id);
ALTER TABLE app.review_request
  ADD CONSTRAINT review_request_world_id_key UNIQUE (organization_id, environment_id, id);

-- Agent connection rows: same Organization (and World, for security events).
ALTER TABLE app.agent_credential
  DROP CONSTRAINT agent_credential_connection_id_fkey,
  ADD CONSTRAINT agent_credential_connection_same_org_fkey
    FOREIGN KEY (organization_id, connection_id) REFERENCES app.agent_connection (organization_id, id);
ALTER TABLE app.agent_connection_permission
  DROP CONSTRAINT agent_connection_permission_connection_id_fkey,
  ADD CONSTRAINT agent_connection_permission_connection_same_org_fkey
    FOREIGN KEY (organization_id, connection_id) REFERENCES app.agent_connection (organization_id, id);
ALTER TABLE app.agent_security_event
  DROP CONSTRAINT agent_security_event_connection_id_fkey,
  DROP CONSTRAINT agent_security_event_environment_id_fkey,
  ADD CONSTRAINT agent_security_event_connection_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, connection_id)
    REFERENCES app.agent_connection (organization_id, environment_id, id),
  ADD CONSTRAINT agent_security_event_world_fkey
    FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id);
ALTER TABLE app.review_request
  DROP CONSTRAINT review_request_connection_id_fkey,
  DROP CONSTRAINT review_request_supersedes_id_fkey,
  ADD CONSTRAINT review_request_connection_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, connection_id)
    REFERENCES app.agent_connection (organization_id, environment_id, id),
  ADD CONSTRAINT review_request_supersedes_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, supersedes_id)
    REFERENCES app.review_request (organization_id, environment_id, id);

-- Action records, permissions and movement loops: same World.
ALTER TABLE app.action_record
  DROP CONSTRAINT action_record_continues_action_id_fkey,
  DROP CONSTRAINT action_record_result_observation_id_fkey,
  DROP CONSTRAINT action_record_look_again_observation_id_fkey,
  DROP CONSTRAINT action_record_organization_id_mate_id_fkey,
  ADD CONSTRAINT action_record_continues_action_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, continues_action_id)
    REFERENCES app.action_record (organization_id, environment_id, id),
  ADD CONSTRAINT action_record_result_observation_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, result_observation_id)
    REFERENCES app.observation (organization_id, environment_id, id),
  ADD CONSTRAINT action_record_look_again_observation_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, look_again_observation_id)
    REFERENCES app.observation (organization_id, environment_id, id),
  ADD CONSTRAINT action_record_mate_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, mate_id)
    REFERENCES app.mate (organization_id, environment_id, id);
ALTER TABLE app.permission
  DROP CONSTRAINT permission_organization_id_mate_id_fkey,
  ADD CONSTRAINT permission_mate_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, mate_id)
    REFERENCES app.mate (organization_id, environment_id, id);
ALTER TABLE app.movement_loop
  DROP CONSTRAINT movement_loop_organization_id_mate_id_fkey,
  ADD CONSTRAINT movement_loop_mate_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, mate_id)
    REFERENCES app.mate (organization_id, environment_id, id) ON DELETE CASCADE;

-- A World's event counter belongs to that World of that Organization.
ALTER TABLE app.world_event_sequence
  DROP CONSTRAINT world_event_sequence_environment_id_fkey,
  DROP CONSTRAINT world_event_sequence_organization_id_fkey,
  ADD CONSTRAINT world_event_sequence_world_fkey
    FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id) ON DELETE CASCADE;

-- The two set-null references: the single-column keys stay; these triggers
-- refuse a target in another Organization or World. Like migration 052 they run
-- as the caller, so row security on the target applies too.
CREATE FUNCTION app.action_record_movement_loop_is_own() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.movement_loop_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.movement_loop AS loop
    WHERE loop.id = NEW.movement_loop_id
      AND loop.organization_id = NEW.organization_id
      AND loop.environment_id = NEW.environment_id
  ) THEN
    RAISE EXCEPTION 'An action can only belong to a movement loop in its own World'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER action_record_movement_loop_is_own
  BEFORE INSERT OR UPDATE OF movement_loop_id, organization_id, environment_id ON app.action_record
  FOR EACH ROW EXECUTE FUNCTION app.action_record_movement_loop_is_own();

CREATE FUNCTION app.movement_loop_investigation_is_own() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.investigation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.investigation AS investigation
    WHERE investigation.id = NEW.investigation_id
      AND investigation.organization_id = NEW.organization_id
      AND investigation.environment_id = NEW.environment_id
  ) THEN
    RAISE EXCEPTION 'A movement loop can only follow an Investigation in its own World'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER movement_loop_investigation_is_own
  BEFORE INSERT OR UPDATE OF investigation_id, organization_id, environment_id ON app.movement_loop
  FOR EACH ROW EXECUTE FUNCTION app.movement_loop_investigation_is_own();

-- Down Migration

DROP TRIGGER movement_loop_investigation_is_own ON app.movement_loop;
DROP FUNCTION app.movement_loop_investigation_is_own();
DROP TRIGGER action_record_movement_loop_is_own ON app.action_record;
DROP FUNCTION app.action_record_movement_loop_is_own();

ALTER TABLE app.world_event_sequence
  DROP CONSTRAINT world_event_sequence_world_fkey,
  ADD CONSTRAINT world_event_sequence_environment_id_fkey
    FOREIGN KEY (environment_id) REFERENCES app.environment (id) ON DELETE CASCADE,
  ADD CONSTRAINT world_event_sequence_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES app.organization (id) ON DELETE CASCADE;

ALTER TABLE app.movement_loop
  DROP CONSTRAINT movement_loop_mate_same_world_fkey,
  ADD CONSTRAINT movement_loop_organization_id_mate_id_fkey
    FOREIGN KEY (organization_id, mate_id) REFERENCES app.mate (organization_id, id) ON DELETE CASCADE;
ALTER TABLE app.permission
  DROP CONSTRAINT permission_mate_same_world_fkey,
  ADD CONSTRAINT permission_organization_id_mate_id_fkey
    FOREIGN KEY (organization_id, mate_id) REFERENCES app.mate (organization_id, id);
ALTER TABLE app.action_record
  DROP CONSTRAINT action_record_continues_action_same_world_fkey,
  DROP CONSTRAINT action_record_result_observation_same_world_fkey,
  DROP CONSTRAINT action_record_look_again_observation_same_world_fkey,
  DROP CONSTRAINT action_record_mate_same_world_fkey,
  ADD CONSTRAINT action_record_continues_action_id_fkey
    FOREIGN KEY (continues_action_id) REFERENCES app.action_record (id),
  ADD CONSTRAINT action_record_result_observation_id_fkey
    FOREIGN KEY (result_observation_id) REFERENCES app.observation (id),
  ADD CONSTRAINT action_record_look_again_observation_id_fkey
    FOREIGN KEY (look_again_observation_id) REFERENCES app.observation (id),
  ADD CONSTRAINT action_record_organization_id_mate_id_fkey
    FOREIGN KEY (organization_id, mate_id) REFERENCES app.mate (organization_id, id);

ALTER TABLE app.review_request
  DROP CONSTRAINT review_request_connection_same_world_fkey,
  DROP CONSTRAINT review_request_supersedes_same_world_fkey,
  ADD CONSTRAINT review_request_connection_id_fkey
    FOREIGN KEY (connection_id) REFERENCES app.agent_connection (id),
  ADD CONSTRAINT review_request_supersedes_id_fkey
    FOREIGN KEY (supersedes_id) REFERENCES app.review_request (id);
ALTER TABLE app.agent_security_event
  DROP CONSTRAINT agent_security_event_connection_same_world_fkey,
  DROP CONSTRAINT agent_security_event_world_fkey,
  ADD CONSTRAINT agent_security_event_connection_id_fkey
    FOREIGN KEY (connection_id) REFERENCES app.agent_connection (id),
  ADD CONSTRAINT agent_security_event_environment_id_fkey
    FOREIGN KEY (environment_id) REFERENCES app.environment (id);
ALTER TABLE app.agent_connection_permission
  DROP CONSTRAINT agent_connection_permission_connection_same_org_fkey,
  ADD CONSTRAINT agent_connection_permission_connection_id_fkey
    FOREIGN KEY (connection_id) REFERENCES app.agent_connection (id);
ALTER TABLE app.agent_credential
  DROP CONSTRAINT agent_credential_connection_same_org_fkey,
  ADD CONSTRAINT agent_credential_connection_id_fkey
    FOREIGN KEY (connection_id) REFERENCES app.agent_connection (id);

ALTER TABLE app.review_request
  DROP CONSTRAINT review_request_world_id_key;
ALTER TABLE app.agent_connection
  DROP CONSTRAINT agent_connection_world_id_key,
  DROP CONSTRAINT agent_connection_organization_id_id_key;
