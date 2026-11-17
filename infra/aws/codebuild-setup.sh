#!/usr/bin/env bash
# Creates the animates-deploy CodeBuild project, which runs infra/aws/deploy.sh
# inside AWS. infra/aws/cloud-deploy.sh uploads a small zip of the code (no docs,
# no image) and starts it, so a deploy sends about 2 MB instead of a 267 MB image.
# Run infra/aws/bootstrap.sh first.
#
# Safe to rerun: each step creates what is missing and updates the rest.
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
PROJECT="animates-deploy"
ROLE="animates-codebuild-deploy"
BUCKET="animates-deploy-source-${ACCOUNT}-use1"
LOG_GROUP="/codebuild/animates-deploy"
export AWS_REGION="$REGION" AWS_PAGER=""

say() { printf '\n== %s\n' "$*"; }

say "Source bucket $BUCKET (private; zips are gone after a week)"
if ! aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  aws s3api create-bucket --bucket "$BUCKET" >/dev/null
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-tagging --bucket "$BUCKET" --tagging 'TagSet=[{Key=Project,Value=animates}]'
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration \
  '{"Rules":[{"ID":"expire-source-zips","Status":"Enabled","Filter":{"Prefix":""},"Expiration":{"Days":7}}]}'

say "Build logs $LOG_GROUP"
aws logs create-log-group --log-group-name "$LOG_GROUP" --tags Project=animates 2>/dev/null || true
aws logs put-retention-policy --log-group-name "$LOG_GROUP" --retention-in-days 30

say "Role $ROLE"
TRUST='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"codebuild.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document "$TRUST" \
    --tags Key=Project,Value=animates --query Role.Arn --output text
fi
# What deploy.sh does: push the image, register the episode task, schedule it, and update the service.
POLICY=$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["logs:CreateLogStream","logs:PutLogEvents"],
  "Resource":"arn:aws:logs:$REGION:$ACCOUNT:log-group:$LOG_GROUP:*"},
 {"Effect":"Allow","Action":["s3:GetObject","s3:GetObjectVersion"],"Resource":"arn:aws:s3:::$BUCKET/*"},
 {"Effect":"Allow","Action":"ecr:GetAuthorizationToken","Resource":"*"},
 {"Effect":"Allow","Action":["ecr:BatchCheckLayerAvailability","ecr:BatchGetImage","ecr:GetDownloadUrlForLayer",
  "ecr:InitiateLayerUpload","ecr:UploadLayerPart","ecr:CompleteLayerUpload","ecr:PutImage"],
  "Resource":"arn:aws:ecr:$REGION:$ACCOUNT:repository/animates-web"},
 {"Effect":"Allow","Action":["secretsmanager:DescribeSecret"],"Resource":"arn:aws:secretsmanager:$REGION:$ACCOUNT:secret:animates/web-*"},
 {"Effect":"Allow","Action":["ec2:DescribeVpcs","ec2:DescribeSubnets","ec2:DescribeSecurityGroups"],"Resource":"*"},
 {"Effect":"Allow","Action":["ecs:RegisterTaskDefinition","ecs:TagResource","ecs:DescribeExpressGatewayService",
  "ecs:UpdateExpressGatewayService","ecs:CreateExpressGatewayService","ecs:DescribeServices"],"Resource":"*"},
 {"Effect":"Allow","Action":["scheduler:GetSchedule","scheduler:CreateSchedule","scheduler:UpdateSchedule"],
  "Resource":"arn:aws:scheduler:$REGION:$ACCOUNT:schedule/default/animates-episodes-*"},
 {"Effect":"Allow","Action":"iam:PassRole","Resource":[
  "arn:aws:iam::$ACCOUNT:role/animates-ecs-execution","arn:aws:iam::$ACCOUNT:role/animates-ecs-infrastructure",
  "arn:aws:iam::$ACCOUNT:role/animates-web-task","arn:aws:iam::$ACCOUNT:role/animates-episodes-task",
  "arn:aws:iam::$ACCOUNT:role/animates-scheduler"]}]}
JSON
)
aws iam put-role-policy --role-name "$ROLE" --policy-name deploy --policy-document "$POLICY"

say "CodeBuild project $PROJECT"
SOURCE="{\"type\":\"S3\",\"location\":\"$BUCKET/source.zip\",\"buildspec\":\"infra/aws/buildspec.yml\"}"
ENVIRONMENT='{"type":"LINUX_CONTAINER","image":"aws/codebuild/standard:7.0","computeType":"BUILD_GENERAL1_MEDIUM","privilegedMode":true}'
LOGS="{\"cloudWatchLogs\":{\"status\":\"ENABLED\",\"groupName\":\"$LOG_GROUP\"}}"
ROLE_ARN="arn:aws:iam::$ACCOUNT:role/$ROLE"
if aws codebuild batch-get-projects --names "$PROJECT" --query 'projects[0].name' --output text | grep -q "$PROJECT"; then
  aws codebuild update-project --name "$PROJECT" --source "$SOURCE" --environment "$ENVIRONMENT" \
    --service-role "$ROLE_ARN" --logs-config "$LOGS" --timeout-in-minutes 30 --query project.arn --output text
else
  # A new role can take a few seconds to be usable by CodeBuild.
  for attempt in 1 2 3 4 5 6; do
    if aws codebuild create-project --name "$PROJECT" --source "$SOURCE" --artifacts type=NO_ARTIFACTS \
      --environment "$ENVIRONMENT" --service-role "$ROLE_ARN" --logs-config "$LOGS" --timeout-in-minutes 30 \
      --tags key=Project,value=animates --query project.arn --output text; then break; fi
    [ "$attempt" = 6 ] && exit 1
    sleep 10
  done
fi
