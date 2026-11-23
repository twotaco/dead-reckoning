#!/usr/bin/env bash
# Deploys inside AWS (the animates-deploy CodeBuild project): uploads a zip of the
# code as it is on GitHub, about 2 MB without docs, and AWS builds the image and
# updates the service. It deploys what is pushed to GitHub, not local changes.
#
#   infra/aws/cloud-deploy.sh            # deploys main
#   infra/aws/cloud-deploy.sh BRANCH     # deploys another pushed branch
#   SPEECH_ENGINE=generative infra/aws/cloud-deploy.sh   # makes lines said aloud with that engine (default neural)
#
# Waits for the build, then for the service to run the new image.
set -euo pipefail
cd "$(dirname "$0")/../.."

REGION="${AWS_REGION:-us-east-1}"
BRANCH="${1:-main}"
export AWS_REGION="$REGION" AWS_PAGER=""
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
BUCKET="animates-deploy-source-${ACCOUNT}-use1"

git fetch --quiet origin "$BRANCH"
COMMIT="$(git rev-parse FETCH_HEAD)"
TAG="${COMMIT:0:7}"
ZIP="$(mktemp -d)/source.zip"
# The image never includes docs or specs (.dockerignore), so they stay behind.
git archive --format=zip -9 -o "$ZIP" "$COMMIT" -- . ':!docs' ':!.kiro'
echo "Uploading $BRANCH at $TAG ($(( $(wc -c <"$ZIP") / 1024 )) KB)"
aws s3 cp --quiet "$ZIP" "s3://$BUCKET/source.zip"
rm -f "$ZIP"

# A Mate knows its Body: SPEECH_ENGINE, when set here, reaches deploy.sh, so the owner can measure each engine.
OVERRIDES=("name=IMAGE_TAG,value=$TAG,type=PLAINTEXT")
if [ -n "${SPEECH_ENGINE:-}" ]; then OVERRIDES+=("name=SPEECH_ENGINE,value=$SPEECH_ENGINE,type=PLAINTEXT"); fi
BUILD="$(aws codebuild start-build --project-name animates-deploy \
  --environment-variables-override "${OVERRIDES[@]}" --query build.id --output text)"
echo "Building in AWS: $BUILD"

last=""
while :; do
  read -r status phase <<<"$(aws codebuild batch-get-builds --ids "$BUILD" \
    --query 'builds[0].[buildStatus,currentPhase]' --output text)"
  if [ "$phase" != "$last" ]; then echo "  $(date +%H:%M:%S) $phase"; last="$phase"; fi
  [ "$status" != "IN_PROGRESS" ] && break
  sleep 15
done

if [ "$status" != "SUCCEEDED" ]; then
  echo "The build $status. Its last log lines:"
  stream="$(aws codebuild batch-get-builds --ids "$BUILD" --query 'builds[0].logs.streamName' --output text)"
  aws logs get-log-events --log-group-name /codebuild/animates-deploy --log-stream-name "$stream" \
    --limit 40 --query 'events[].message' --output text | tr '\t' '\n'
  exit 1
fi

echo "Built and pushed animates-web:$TAG. Waiting for the service to run it..."
for _ in $(seq 1 60); do
  running="$(for task in $(aws ecs list-tasks --cluster animates --service-name animates-web --query 'taskArns[]' --output text); do
    aws ecs describe-tasks --cluster animates --tasks "$task" --query 'tasks[0].containers[0].image' --output text; done)"
  rollout="$(aws ecs describe-services --cluster animates --services animates-web \
    --query 'services[0].deployments[?status==`PRIMARY`].rolloutState | [0]' --output text)"
  if [ "$rollout" = "COMPLETED" ] && [ -n "$running" ] && ! echo "$running" | grep -qv ":$TAG\$"; then
    echo "Live: every task runs animates-web:$TAG. Checking that it reaches the database..."
    # Running is not working: on 2026-11-17 four deploys ran but couldn't read the database's
    # certificate, and every database call failed for three hours while this script said "Live".
    endpoint="$(aws ecs describe-express-gateway-service \
      --service-arn "arn:aws:ecs:$REGION:$ACCOUNT:service/animates/animates-web" \
      --query 'service.activeConfigurations[0].ingressPaths[0].endpoint' --output text)"
    case "$endpoint" in http*) ;; *) endpoint="https://$endpoint" ;; esac
    for _ in $(seq 1 12); do
      if answer="$(curl -fsS --max-time 10 "$endpoint/health/database" 2>&1)"; then
        echo "Working: $answer"
        exit 0
      fi
      sleep 10
    done
    echo "NOT WORKING: animates-web:$TAG runs, but $endpoint/health/database still fails after 2 minutes:"
    echo "  $answer"
    echo "Its recent log lines:"
    aws logs filter-log-events --log-group-name /ecs/animates-web \
      --start-time $(( ($(date +%s) - 600) * 1000 )) --filter-pattern '?error ?Warning ?failed' \
      --query 'events[-15:].message' --output text | tr '\t' '\n'
    exit 1
  fi
  sleep 20
done
echo "The build finished, but the service isn't running $TAG yet after 20 minutes. Check the ECS console."
exit 1
