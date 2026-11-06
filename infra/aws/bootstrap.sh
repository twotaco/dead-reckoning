#!/usr/bin/env bash
# Creates the long-lived AWS resources for Animates in us-east-1.
# Safe to rerun: each step skips what already exists. Touches nothing outside
# resources named animates-* and tagged Project=animates.
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
BUCKET="animates-evidence-${ACCOUNT}-use1"
REPO="animates-web"
CLUSTER="animates"
LOG_GROUP="/ecs/animates-web"
TAG_KV="Key=Project,Value=animates"
export AWS_REGION="$REGION" AWS_PAGER=""

say() { printf '\n== %s\n' "$*"; }

say "Evidence bucket $BUCKET (private, encrypted, no listing for the app)"
if ! aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  aws s3api create-bucket --bucket "$BUCKET" >/dev/null
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-tagging --bucket "$BUCKET" --tagging "TagSet=[{$TAG_KV}]"

say "Container registry $REPO"
if ! aws ecr describe-repositories --repository-names "$REPO" >/dev/null 2>&1; then
  aws ecr create-repository --repository-name "$REPO" --image-scanning-configuration scanOnPush=true \
    --tags "$TAG_KV" >/dev/null
fi
aws ecr put-lifecycle-policy --repository-name "$REPO" --lifecycle-policy-text \
  '{"rules":[{"rulePriority":1,"description":"keep last 10 images","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},"action":{"type":"expire"}}]}' >/dev/null

say "Log group $LOG_GROUP"
aws logs create-log-group --log-group-name "$LOG_GROUP" --tags Project=animates 2>/dev/null || true
aws logs put-retention-policy --log-group-name "$LOG_GROUP" --retention-in-days 30

say "Secret animates/web (fill values later; never commit them)"
if ! aws secretsmanager describe-secret --secret-id animates/web >/dev/null 2>&1; then
  aws secretsmanager create-secret --name animates/web --tags "$TAG_KV" --secret-string \
    '{"SUPABASE_RUNTIME_DATABASE_URL":"","SUPABASE_URL":"","SUPABASE_AUTH_ISSUER":""}' >/dev/null
fi

ensure_role() { # name, trusted service
  if ! aws iam get-role --role-name "$1" >/dev/null 2>&1; then
    aws iam create-role --role-name "$1" --tags "$TAG_KV" --assume-role-policy-document \
      "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"$2\"},\"Action\":\"sts:AssumeRole\"}]}" >/dev/null
  fi
}

say "IAM role animates-ecs-execution (pull image, write logs, read animates/* secrets)"
ensure_role animates-ecs-execution ecs-tasks.amazonaws.com
aws iam attach-role-policy --role-name animates-ecs-execution \
  --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy
aws iam put-role-policy --role-name animates-ecs-execution --policy-name animates-secrets --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"secretsmanager:GetSecretValue\",\"Resource\":\"arn:aws:secretsmanager:$REGION:$ACCOUNT:secret:animates/*\"}]}"

say "IAM role animates-ecs-infrastructure (lets ECS Express Mode manage the load balancer)"
ensure_role animates-ecs-infrastructure ecs.amazonaws.com
aws iam attach-role-policy --role-name animates-ecs-infrastructure \
  --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSInfrastructureRoleforExpressGatewayServices

say "IAM role animates-web-task (the app: Bedrock models, evidence objects only)"
ensure_role animates-web-task ecs-tasks.amazonaws.com
aws iam put-role-policy --role-name animates-web-task --policy-name animates-web --policy-document "$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Sid":"Models","Effect":"Allow","Action":["bedrock:InvokeModel","bedrock:InvokeModelWithResponseStream"],
  "Resource":["arn:aws:bedrock:*::foundation-model/*","arn:aws:bedrock:*:$ACCOUNT:inference-profile/*"]},
 {"Sid":"EvidenceObjects","Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],
  "Resource":["arn:aws:s3:::$BUCKET/org/*","arn:aws:s3:::$BUCKET/smoke/*"]}
]}
JSON
)"

say "ECS cluster $CLUSTER"
if [ "$(aws ecs describe-clusters --clusters "$CLUSTER" --query 'clusters[0].status' --output text)" != "ACTIVE" ]; then
  aws ecs create-cluster --cluster-name "$CLUSTER" --tags key=Project,value=animates >/dev/null
fi

say "Done. Bucket=$BUCKET Repo=$ACCOUNT.dkr.ecr.$REGION.amazonaws.com/$REPO Cluster=$CLUSTER"
