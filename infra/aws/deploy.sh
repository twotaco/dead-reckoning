#!/usr/bin/env bash
# Builds the container, pushes it to ECR, and creates or updates the
# animates-web ECS Express Mode service. Run infra/aws/bootstrap.sh first.
# Prefer infra/aws/cloud-deploy.sh, which runs this inside AWS and uploads nothing.
set -euo pipefail
cd "$(dirname "$0")/../.."

REGION="${AWS_REGION:-us-east-1}"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
REGISTRY="$ACCOUNT.dkr.ecr.$REGION.amazonaws.com"
SERVICE="animates-web"
CLUSTER="animates"
# CodeBuild (cloud-deploy.sh) names the commit it built in IMAGE_TAG.
TAG="${IMAGE_TAG:-$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- . ':!.kiro' || echo "-dirty-$(date +%s)")}"
IMAGE="$REGISTRY/animates-web:$TAG"
BEDROCK_MODEL_ID="${BEDROCK_MODEL_ID:-global.moonshotai.kimi-k3}"
# The daily episode's Episode_Writer, chosen by the Episode_Eval on 28 November 2026 (apps/api/scripts/episodes/scorecard.md).
EPISODE_MODEL_ID="${EPISODE_MODEL_ID:-global.moonshotai.kimi-k3}"
# The Mates' voices in the Channel and their reflections; it must take images, since Mates see their
# devices' pictures. The Director picks who speaks, runs each Heartbeat, and keeps each World's running
# summary. Both are Gemini 3.8 Flash on Vertex AI since 20 November 2026, chosen with
# apps/api/scripts/scene-test.ts: close to Sonnet 4.6 on quality and faster between lines, without
# Bedrock's 50-requests-a-minute limit on Sonnet, which the Worlds kept hitting. Mates and the Director
# use one provider: "gemini-…" ids go to Vertex AI in GEMINI_GCP_PROJECT, signed in as the portraits
# are; any other id goes to Bedrock. GEMINI_THINKING_LEVEL "low" was faster than "medium" and no worse.
MATE_MODEL_ID="${MATE_MODEL_ID:-gemini-3.8-flash}"
DIRECTOR_MODEL_ID="${DIRECTOR_MODEL_ID:-gemini-3.8-flash}"
GEMINI_GCP_PROJECT="${GEMINI_GCP_PROJECT:-animates-world-1119}"
GEMINI_THINKING_LEVEL="${GEMINI_THINKING_LEVEL:-low}"
# A board's voice: what a board's microphones heard is transcribed by Gemini on Vertex AI in the same project, signed in
# the same way. Set TRANSCRIPTION_MODEL_ID="" to turn transcription off (recordings are then dropped).
TRANSCRIPTION_MODEL_ID="${TRANSCRIPTION_MODEL_ID-$MATE_MODEL_ID}"
# A Mate knows its Body: the speech engine a line said aloud is made with, neural (sooner) or generative (most natural).
SPEECH_ENGINE="${SPEECH_ENGINE:-neural}"
# Mate portraits: Nano Banana on Vertex AI in Google Cloud, reached with Workload Identity Federation
# from the animates-web-task role (no key stored). Set PORTRAIT_GCP_PROJECT="" to turn portraits off.
PORTRAIT_GCP_PROJECT="${PORTRAIT_GCP_PROJECT-animates-world-1119}"
PORTRAIT_GCP_AUDIENCE="${PORTRAIT_GCP_AUDIENCE:-//iam.googleapis.com/projects/763036263390/locations/global/workloadIdentityPools/animates-aws/providers/aws-ecs}"
PORTRAIT_GCP_SERVICE_ACCOUNT="${PORTRAIT_GCP_SERVICE_ACCOUNT:-mate-portraits@animates-world-1119.iam.gserviceaccount.com}"
# The public workspace the site shows: read by a read-only observer, with the
# characters running as the workspace's character agent.
WORKSPACE="${WORKSPACE:-workspaces/yamanakako-cottage.json}"
workspace_field() { node -p "require('./$WORKSPACE').$1"; }
ANIMATES_ORGANIZATION_ID="$(workspace_field organizationId)"
ANIMATES_ENVIRONMENT_ID="$(workspace_field environmentId)"
ANIMATES_VIEWER_USER_ID="$(workspace_field publicViewer.userId)"
ANIMATES_CHARACTER_AGENT_ID="$(workspace_field characterAgent.id)"
WORKSPACE_TIME_ZONE="$(workspace_field timeZone)"
# The address agents and boards use, and the service's own address, which /mcp keeps accepting
# so a connection set up before animates.world pointed here still works. See infra/aws/DOMAIN.md.
PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-https://animates.world}"
ALSO_ACCEPTED_ORIGINS="${ALSO_ACCEPTED_ORIGINS:-https://an-ba0f4766fd634602b6984d2e49017130.ecs.us-east-1.on.aws}"
# Public Cloudflare Turnstile site key for the sign-in bot check (the secret key lives only in Supabase).
TURNSTILE_SITE_KEY="${TURNSTILE_SITE_KEY-0x4AAAAAAGbOKlQ8NO2SJJEY}"
# CloudWatch RUM app monitor for page views and product steps (from infra/aws/analytics.sh). Not secret.
RUM_APP_MONITOR_ID="${RUM_APP_MONITOR_ID:-07f23168-7e94-4045-8d57-4b4b9d71d564}"
export AWS_REGION="$REGION" AWS_PAGER=""

WEB_SECRET="$(aws secretsmanager describe-secret --secret-id animates/web --query ARN --output text)"
VPC="$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)"
SUBNETS="$(aws ec2 describe-subnets --filters Name=vpc-id,Values="$VPC" Name=default-for-az,Values=true \
  --query 'Subnets[].SubnetId' --output text | tr '\t' ',')"
EPISODES_SG="$(aws ec2 describe-security-groups --filters Name=group-name,Values=animates-episodes Name=vpc-id,Values="$VPC" \
  --query 'SecurityGroups[0].GroupId' --output text)"

echo "== Building and pushing $IMAGE"
aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
# Plain gzip Docker layers and no attestation manifest: with Docker Desktop's
# containerd image store, reused layers were once pushed in a form Fargate
# refused ("mismatched image rootfs and manifest layers").
docker buildx build --platform linux/amd64 --provenance=false --sbom=false \
  --output "type=image,name=$IMAGE,push=true,compression=gzip,force-compression=true,oci-mediatypes=false" .

echo "== Registering the episode task definition"
EPISODES_CONTAINER=$(cat <<JSON
[{"name":"episodes","image":"$IMAGE","essential":true,
  "command":["node","packages/episodes/dist/cli/daily.js"],
  "environment":[
   {"name":"AWS_REGION","value":"$REGION"},
   {"name":"EPISODE_MODEL_ID","value":"$EPISODE_MODEL_ID"},
   {"name":"EVIDENCE_BUCKET","value":"animates-evidence-$ACCOUNT-use1"}],
  "secrets":[{"name":"SUPABASE_RUNTIME_DATABASE_URL","valueFrom":"$WEB_SECRET:SUPABASE_RUNTIME_DATABASE_URL::"}],
  "logConfiguration":{"logDriver":"awslogs","options":{
   "awslogs-group":"/ecs/animates-episodes","awslogs-region":"$REGION","awslogs-stream-prefix":"episodes"}}}]
JSON
)
EPISODES_TASK_ARN="$(aws ecs register-task-definition --family animates-episodes \
  --requires-compatibilities FARGATE --network-mode awsvpc --cpu 1024 --memory 2048 \
  --runtime-platform cpuArchitecture=X86_64,operatingSystemFamily=LINUX \
  --execution-role-arn "arn:aws:iam::$ACCOUNT:role/animates-ecs-execution" \
  --task-role-arn "arn:aws:iam::$ACCOUNT:role/animates-episodes-task" \
  --container-definitions "$EPISODES_CONTAINER" --tags key=Project,value=animates \
  --query taskDefinition.taskDefinitionArn --output text)"
echo "$EPISODES_TASK_ARN"

# Nightly episode for the workspace, ten minutes after its local midnight.
SCHEDULE="animates-episodes-${ANIMATES_ENVIRONMENT_ID:0:8}"
SCHEDULE_TARGET="$(EPISODES_TASK_ARN="$EPISODES_TASK_ARN" SUBNETS="$SUBNETS" EPISODES_SG="$EPISODES_SG" \
  ORG="$ANIMATES_ORGANIZATION_ID" ENV_ID="$ANIMATES_ENVIRONMENT_ID" REGION="$REGION" ACCOUNT="$ACCOUNT" python3 -c '
import json, os
e = os.environ
region, account = e["REGION"], e["ACCOUNT"]
print(json.dumps({
  "Arn": "arn:aws:ecs:%s:%s:cluster/animates" % (region, account),
  "RoleArn": "arn:aws:iam::%s:role/animates-scheduler" % account,
  "EcsParameters": {
    "TaskDefinitionArn": e["EPISODES_TASK_ARN"], "LaunchType": "FARGATE", "TaskCount": 1,
    "NetworkConfiguration": {"awsvpcConfiguration": {
      "Subnets": e["SUBNETS"].split(","), "SecurityGroups": [e["EPISODES_SG"]], "AssignPublicIp": "ENABLED"}}},
  "Input": json.dumps({"containerOverrides": [{"name": "episodes", "command": [
    "node", "packages/episodes/dist/cli/daily.js", "--organization", e["ORG"], "--environment", e["ENV_ID"]]}]}),
  "RetryPolicy": {"MaximumRetryAttempts": 0}}))')"
if aws scheduler get-schedule --name "$SCHEDULE" >/dev/null 2>&1; then SCHEDULE_OP=update-schedule; else SCHEDULE_OP=create-schedule; fi
aws scheduler "$SCHEDULE_OP" --name "$SCHEDULE" --schedule-expression "cron(10 0 * * ? *)" \
  --schedule-expression-timezone "$WORKSPACE_TIME_ZONE" --flexible-time-window Mode=OFF \
  --target "$SCHEDULE_TARGET" --state ENABLED --query ScheduleArn --output text

CONTAINER=$(cat <<JSON
{"image":"$IMAGE","containerPort":3000,
 "awsLogsConfiguration":{"logGroup":"/ecs/animates-web","logStreamPrefix":"ecs"},
 "environment":[
  {"name":"AWS_REGION","value":"$REGION"},
  {"name":"BEDROCK_MODEL_ID","value":"$BEDROCK_MODEL_ID"},
  {"name":"MATE_MODEL_ID","value":"$MATE_MODEL_ID"},
  {"name":"DIRECTOR_MODEL_ID","value":"$DIRECTOR_MODEL_ID"},
  {"name":"GEMINI_GCP_PROJECT","value":"$GEMINI_GCP_PROJECT"},
  {"name":"GEMINI_THINKING_LEVEL","value":"$GEMINI_THINKING_LEVEL"},
  {"name":"TRANSCRIPTION_MODEL_ID","value":"$TRANSCRIPTION_MODEL_ID"},
  {"name":"SPEECH_ENGINE","value":"$SPEECH_ENGINE"},
  {"name":"PORTRAIT_GCP_PROJECT","value":"$PORTRAIT_GCP_PROJECT"},
  {"name":"PORTRAIT_GCP_AUDIENCE","value":"$PORTRAIT_GCP_AUDIENCE"},
  {"name":"PORTRAIT_GCP_SERVICE_ACCOUNT","value":"$PORTRAIT_GCP_SERVICE_ACCOUNT"},
  {"name":"EVIDENCE_BUCKET","value":"animates-evidence-$ACCOUNT-use1"},
  {"name":"SUPABASE_AUTH_AUDIENCE","value":"authenticated"},
  {"name":"ANIMATES_ORGANIZATION_ID","value":"$ANIMATES_ORGANIZATION_ID"},
  {"name":"ANIMATES_ENVIRONMENT_ID","value":"$ANIMATES_ENVIRONMENT_ID"},
  {"name":"ANIMATES_VIEWER_USER_ID","value":"$ANIMATES_VIEWER_USER_ID"},
  {"name":"ANIMATES_CHARACTER_AGENT_ID","value":"$ANIMATES_CHARACTER_AGENT_ID"},
  {"name":"ANIMATES_CLUSTER","value":"$CLUSTER"},
  {"name":"ANIMATES_EPISODE_TASK_DEFINITION","value":"animates-episodes"},
  {"name":"ANIMATES_EPISODE_SUBNETS","value":"$SUBNETS"},
  {"name":"ANIMATES_EPISODE_SECURITY_GROUPS","value":"$EPISODES_SG"},
  {"name":"ANIMATES_PUBLIC_ORIGIN","value":"$PUBLIC_ORIGIN"},
  {"name":"ANIMATES_ALSO_ACCEPTED_ORIGINS","value":"$ALSO_ACCEPTED_ORIGINS"},
  {"name":"ANIMATES_TRUST_FORWARDED_PROTO","value":"1"},
  {"name":"TURNSTILE_SITE_KEY","value":"$TURNSTILE_SITE_KEY"},
  {"name":"ANIMATES_RUM_APP_MONITOR_ID","value":"$RUM_APP_MONITOR_ID"}],
 "secrets":[
  {"name":"SUPABASE_RUNTIME_DATABASE_URL","valueFrom":"$WEB_SECRET:SUPABASE_RUNTIME_DATABASE_URL::"},
  {"name":"SUPABASE_URL","valueFrom":"$WEB_SECRET:SUPABASE_URL::"},
  {"name":"SUPABASE_AUTH_ISSUER","valueFrom":"$WEB_SECRET:SUPABASE_AUTH_ISSUER::"},
  {"name":"SUPABASE_PUBLISHABLE_KEY","valueFrom":"$WEB_SECRET:SUPABASE_PUBLISHABLE_KEY::"},
  {"name":"AGENT_CREDENTIAL_PEPPER","valueFrom":"$WEB_SECRET:AGENT_CREDENTIAL_PEPPER::"},
  {"name":"SOCIAL_CREDENTIAL_KEY","valueFrom":"$WEB_SECRET:SOCIAL_CREDENTIAL_KEY::"},
  {"name":"SOCIAL_INSTAGRAM_CLIENT_ID","valueFrom":"$WEB_SECRET:SOCIAL_INSTAGRAM_CLIENT_ID::"},
  {"name":"SOCIAL_INSTAGRAM_CLIENT_SECRET","valueFrom":"$WEB_SECRET:SOCIAL_INSTAGRAM_CLIENT_SECRET::"}]}
JSON
)

SERVICE_ARN="arn:aws:ecs:$REGION:$ACCOUNT:service/$CLUSTER/$SERVICE"
STATUS="$(aws ecs describe-express-gateway-service --service-arn "$SERVICE_ARN" \
  --query 'service.status.statusCode' --output text 2>/dev/null || echo MISSING)"

if [ "$STATUS" = "MISSING" ] || [ "$STATUS" = "INACTIVE" ]; then
  echo "== Creating Express Mode service $SERVICE"
  aws ecs create-express-gateway-service \
    --service-name "$SERVICE" --cluster "$CLUSTER" \
    --execution-role-arn "arn:aws:iam::$ACCOUNT:role/animates-ecs-execution" \
    --infrastructure-role-arn "arn:aws:iam::$ACCOUNT:role/animates-ecs-infrastructure" \
    --task-role-arn "arn:aws:iam::$ACCOUNT:role/animates-web-task" \
    --health-check-path /health --cpu 512 --memory 1024 \
    --primary-container "$CONTAINER" \
    --scaling-target '{"minTaskCount":1,"maxTaskCount":2}' \
    --tags key=Project,value=animates \
    --query 'service.[serviceArn,status.statusCode]' --output text
else
  echo "== Updating Express Mode service $SERVICE ($STATUS)"
  aws ecs update-express-gateway-service --service-arn "$SERVICE_ARN" \
    --primary-container "$CONTAINER" \
    --query 'service.[serviceArn,status.statusCode]' --output text
fi

echo "== Service URL (ready once the deployment finishes):"
aws ecs describe-express-gateway-service --service-arn "$SERVICE_ARN" \
  --query 'service.activeConfigurations[0].ingressPaths[0].endpoint' --output text
