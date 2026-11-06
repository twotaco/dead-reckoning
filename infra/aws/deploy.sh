#!/usr/bin/env bash
# Builds the container, pushes it to ECR, and creates or updates the
# animates-web ECS Express Mode service. Run infra/aws/bootstrap.sh first.
set -euo pipefail
cd "$(dirname "$0")/../.."

REGION="${AWS_REGION:-us-east-1}"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
REGISTRY="$ACCOUNT.dkr.ecr.$REGION.amazonaws.com"
SERVICE="animates-web"
CLUSTER="animates"
TAG="$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- . ':!.kiro' || echo "-dirty-$(date +%s)")"
IMAGE="$REGISTRY/animates-web:$TAG"
BEDROCK_MODEL_ID="${BEDROCK_MODEL_ID:-global.moonshotai.kimi-k3}"
# The public workspace the site shows: read by a read-only observer, with the
# characters running as the workspace's character agent.
WORKSPACE="${WORKSPACE:-workspaces/yamanakako-cottage.json}"
workspace_field() { node -p "require('./$WORKSPACE').$1"; }
ANIMATES_ORGANIZATION_ID="$(workspace_field organizationId)"
ANIMATES_ENVIRONMENT_ID="$(workspace_field environmentId)"
ANIMATES_VIEWER_USER_ID="$(workspace_field publicViewer.userId)"
ANIMATES_CHARACTER_AGENT_ID="$(workspace_field characterAgent.id)"
export AWS_REGION="$REGION" AWS_PAGER=""

WEB_SECRET="$(aws secretsmanager describe-secret --secret-id animates/web --query ARN --output text)"

echo "== Building and pushing $IMAGE"
aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
docker buildx build --platform linux/amd64 -t "$IMAGE" --push .

CONTAINER=$(cat <<JSON
{"image":"$IMAGE","containerPort":3000,
 "awsLogsConfiguration":{"logGroup":"/ecs/animates-web","logStreamPrefix":"ecs"},
 "environment":[
  {"name":"AWS_REGION","value":"$REGION"},
  {"name":"BEDROCK_MODEL_ID","value":"$BEDROCK_MODEL_ID"},
  {"name":"EVIDENCE_BUCKET","value":"animates-evidence-$ACCOUNT-use1"},
  {"name":"SUPABASE_AUTH_AUDIENCE","value":"authenticated"},
  {"name":"ANIMATES_ORGANIZATION_ID","value":"$ANIMATES_ORGANIZATION_ID"},
  {"name":"ANIMATES_ENVIRONMENT_ID","value":"$ANIMATES_ENVIRONMENT_ID"},
  {"name":"ANIMATES_VIEWER_USER_ID","value":"$ANIMATES_VIEWER_USER_ID"},
  {"name":"ANIMATES_CHARACTER_AGENT_ID","value":"$ANIMATES_CHARACTER_AGENT_ID"}],
 "secrets":[
  {"name":"SUPABASE_RUNTIME_DATABASE_URL","valueFrom":"$WEB_SECRET:SUPABASE_RUNTIME_DATABASE_URL::"},
  {"name":"SUPABASE_URL","valueFrom":"$WEB_SECRET:SUPABASE_URL::"},
  {"name":"SUPABASE_AUTH_ISSUER","valueFrom":"$WEB_SECRET:SUPABASE_AUTH_ISSUER::"},
  {"name":"SUPABASE_PUBLISHABLE_KEY","valueFrom":"$WEB_SECRET:SUPABASE_PUBLISHABLE_KEY::"}]}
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
