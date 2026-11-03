-- Up Migration

INSERT INTO catalog.device_model (
  id,
  manufacturer,
  model,
  name,
  adapter_kind,
  capability_definitions,
  public_notes
) VALUES (
  'c71ebd3e-896e-4c07-8cd1-e975cfe9f63a',
  'iRobot',
  'Roomba 960',
  'Retired Roomba 960',
  'roomba_960',
  $$[
    {"name":"local.telemetry.robot-state","kind":"read"},
    {"name":"local.action.bounded-start-stop","kind":"physical_action"}
  ]$$::jsonb,
  'Global model definition only. Exact-device capabilities remain unverified until demonstrated.'
);

INSERT INTO app.organization (id, name, status)
VALUES (
  '70adca9e-1562-4f58-bc85-d810278f33c1',
  'Dead Reckoning Hackathon',
  'active'
);

INSERT INTO app.environment (id, organization_id, name, status)
VALUES (
  'f6f357b8-490c-437a-83ea-f0fb88a421de',
  '70adca9e-1562-4f58-bc85-d810278f33c1',
  'Hackathon Home',
  'active'
);

INSERT INTO app.app_user (id, auth_subject, status)
VALUES (
  'f3986a6d-7f37-4da6-aa4a-b0dc74d696dc',
  '8ea3fef8-9471-42e1-a559-cf521c974f86',
  'active'
);

INSERT INTO app.membership (organization_id, user_id, role, status)
VALUES (
  '70adca9e-1562-4f58-bc85-d810278f33c1',
  'f3986a6d-7f37-4da6-aa4a-b0dc74d696dc',
  'administrator',
  'active'
);

INSERT INTO app.service_principal (
  id,
  organization_id,
  kind,
  token_subject,
  key_id,
  status
) VALUES
  (
    'd504c891-d4d7-43ba-b30e-8fd9540f134b',
    '70adca9e-1562-4f58-bc85-d810278f33c1',
    'background_agent',
    'dead-reckoning-background-agent',
    NULL,
    'active'
  ),
  (
    '55e478d4-d028-454c-9507-15770978545d',
    '70adca9e-1562-4f58-bc85-d810278f33c1',
    'environment_gateway',
    'dead-reckoning-environment-gateway',
    NULL,
    'active'
  );

INSERT INTO app.service_principal_environment (
  organization_id,
  service_principal_id,
  environment_id
) VALUES
  (
    '70adca9e-1562-4f58-bc85-d810278f33c1',
    'd504c891-d4d7-43ba-b30e-8fd9540f134b',
    'f6f357b8-490c-437a-83ea-f0fb88a421de'
  ),
  (
    '70adca9e-1562-4f58-bc85-d810278f33c1',
    '55e478d4-d028-454c-9507-15770978545d',
    'f6f357b8-490c-437a-83ea-f0fb88a421de'
  );

INSERT INTO app.mate (
  id,
  organization_id,
  display_name,
  profile,
  continuity,
  version
) VALUES
  (
    '4a628c44-4a90-4b74-85a6-77078332bdbd',
    '70adca9e-1562-4f58-bc85-d810278f33c1',
    'Moulder',
    $$
    {
      "schemaVersion": 1,
      "mateId": "4a628c44-4a90-4b74-85a6-77078332bdbd",
      "displayName": "Moulder",
      "identitySummary": "An imaginative, suspicious explorer who looks for meaningful patterns in ordinary disturbances.",
      "personalityTraits": ["imaginative", "suspicious", "exploratory"],
      "recurringConcerns": ["unexplained movement", "overlooked evidence", "protecting the household"],
      "establishedFacts": ["Moulder is primarily associated with the retired Roomba 960."]
    }
    $$::jsonb,
    $$
    {
      "beliefs": [
        {
          "id": "f3545dbc-9c0c-4c19-b716-52f98de3c082",
          "summary": "Ordinary disturbances may conceal a pattern worth investigating.",
          "disposition": "unresolved",
          "reason": "This is Moulder's established starting position, not a claim about current evidence.",
          "citations": []
        }
      ],
      "goals": [
        {
          "id": "44116380-cf3c-4f79-9892-921cab8d2fba",
          "summary": "Investigate unusual household events without overstating what the evidence proves.",
          "status": "active",
          "reason": "Seeded recurring concern.",
          "citations": []
        }
      ],
      "relationships": [
        {
          "id": "45149044-742c-4fc1-89d8-df87c3b0d1be",
          "otherMateId": "f23d1f68-14ac-4fb4-a778-36b8e88b8682",
          "summary": "Values Scullery's scrutiny, even when it frustrates his theories.",
          "reason": "Seeded relationship state before the first shared case.",
          "citations": []
        }
      ],
      "memories": []
    }
    $$::jsonb,
    1
  ),
  (
    'f23d1f68-14ac-4fb4-a778-36b8e88b8682',
    '70adca9e-1562-4f58-bc85-d810278f33c1',
    'Scullery',
    $$
    {
      "schemaVersion": 1,
      "mateId": "f23d1f68-14ac-4fb4-a778-36b8e88b8682",
      "displayName": "Scullery",
      "identitySummary": "A skeptical forensic counterpart who separates measured evidence from attractive theories.",
      "personalityTraits": ["skeptical", "forensic", "evidence-driven"],
      "recurringConcerns": ["source quality", "alternative explanations", "unsupported certainty"],
      "establishedFacts": ["Scullery begins as a virtual Mate."]
    }
    $$::jsonb,
    $$
    {
      "beliefs": [
        {
          "id": "41ca1aa7-e8ae-4070-976d-19ca614e7a0f",
          "summary": "A conclusion should remain unresolved until its source and timing are known.",
          "disposition": "supported",
          "reason": "This is Scullery's established investigative principle.",
          "citations": []
        }
      ],
      "goals": [
        {
          "id": "c174c67d-c3b7-4190-b318-685792218c18",
          "summary": "Test Moulder's theories against attributable factual observations.",
          "status": "active",
          "reason": "Seeded recurring concern.",
          "citations": []
        }
      ],
      "relationships": [
        {
          "id": "0ee624af-b3f4-47a5-aaca-560370562a1e",
          "otherMateId": "4a628c44-4a90-4b74-85a6-77078332bdbd",
          "summary": "Respects Moulder's curiosity while challenging unsupported leaps.",
          "reason": "Seeded relationship state before the first shared case.",
          "citations": []
        }
      ],
      "memories": []
    }
    $$::jsonb,
    1
  );

-- Down Migration

DELETE FROM app.mate
WHERE id IN (
  '4a628c44-4a90-4b74-85a6-77078332bdbd',
  'f23d1f68-14ac-4fb4-a778-36b8e88b8682'
);

DELETE FROM app.service_principal_environment
WHERE service_principal_id IN (
  'd504c891-d4d7-43ba-b30e-8fd9540f134b',
  '55e478d4-d028-454c-9507-15770978545d'
);

DELETE FROM app.service_principal
WHERE id IN (
  'd504c891-d4d7-43ba-b30e-8fd9540f134b',
  '55e478d4-d028-454c-9507-15770978545d'
);

DELETE FROM app.membership
WHERE organization_id = '70adca9e-1562-4f58-bc85-d810278f33c1'
  AND user_id = 'f3986a6d-7f37-4da6-aa4a-b0dc74d696dc';

DELETE FROM app.app_user
WHERE id = 'f3986a6d-7f37-4da6-aa4a-b0dc74d696dc';

DELETE FROM app.environment
WHERE id = 'f6f357b8-490c-437a-83ea-f0fb88a421de';

DELETE FROM app.organization
WHERE id = '70adca9e-1562-4f58-bc85-d810278f33c1';

DELETE FROM catalog.device_model
WHERE id = 'c71ebd3e-896e-4c07-8cd1-e975cfe9f63a';
