#!/usr/bin/env bash
# Emails the owner when animates.world is down or the worker keeps giving up on work.
#
#   ALERT_EMAIL=you@example.com bash infra/aws/alarms.sh
#
# Safe to rerun: each step finds what already exists and updates it. Rerun it to change
# a threshold or add an address (a new address gets a confirmation email to click).
# Touches nothing outside resources named animates-* and tagged Project=animates.
# The address is never written into this repository.
set -euo pipefail

: "${ALERT_EMAIL:?Set ALERT_EMAIL to the address that should get the alerts}"
REGION="us-east-1" # Route 53 health check metrics exist only in us-east-1.
DOMAIN="animates.world"
HEALTH_PATH="/health/database" # 200 only when the service is up and reaches the database.
TOPIC_NAME="animates-alerts"
HEALTH_CHECK_NAME="animates-site"
SITE_ALARM="animates-site-down"
LOG_GROUP="/ecs/animates-web"
FILTER_NAME="animates-worker-failed-for-good"
METRIC_NAMESPACE="Animates"
METRIC_NAME="WorkerJobsFailedForGood"
WORKER_ALARM="animates-worker-failures"
WORKER_THRESHOLD="${WORKER_THRESHOLD:-5}" # jobs given up on within one hour
export AWS_REGION="$REGION" AWS_PAGER=""

say() { printf '\n== %s\n' "$*"; }

say "Email topic $TOPIC_NAME"
TOPIC_ARN="$(aws sns create-topic --name "$TOPIC_NAME" --tags Key=Project,Value=animates \
  --query TopicArn --output text)"
if aws sns list-subscriptions-by-topic --topic-arn "$TOPIC_ARN" \
    --query "Subscriptions[?Endpoint=='$ALERT_EMAIL'].SubscriptionArn" --output text | grep -q .; then
  echo "Already subscribed (or waiting for the confirmation click)."
else
  aws sns subscribe --topic-arn "$TOPIC_ARN" --protocol email --notification-endpoint "$ALERT_EMAIL" >/dev/null
  echo "Subscribed. Click the link in the confirmation email from AWS, or no alert is sent."
fi

say "Route 53 health check $HEALTH_CHECK_NAME on https://$DOMAIN$HEALTH_PATH"
HEALTH_CHECK_ID=""
for id in $(aws route53 list-health-checks --query "HealthChecks[].Id" --output text); do
  name="$(aws route53 list-tags-for-resource --resource-type healthcheck --resource-id "$id" \
    --query "ResourceTagSet.Tags[?Key=='Name'].Value" --output text)"
  if [ "$name" = "$HEALTH_CHECK_NAME" ]; then HEALTH_CHECK_ID="$id"; fi
done
if [ -z "$HEALTH_CHECK_ID" ]; then
  HEALTH_CHECK_ID="$(aws route53 create-health-check --caller-reference "$HEALTH_CHECK_NAME-$(date +%s)" \
    --health-check-config "Type=HTTPS,FullyQualifiedDomainName=$DOMAIN,Port=443,ResourcePath=$HEALTH_PATH,RequestInterval=30,FailureThreshold=3,EnableSNI=true" \
    --query HealthCheck.Id --output text)"
  aws route53 change-tags-for-resource --resource-type healthcheck --resource-id "$HEALTH_CHECK_ID" \
    --add-tags Key=Name,Value="$HEALTH_CHECK_NAME" Key=Project,Value=animates
fi
echo "Health check $HEALTH_CHECK_ID"

say "Alarm $SITE_ALARM: the health check fails for two minutes in a row"
aws cloudwatch put-metric-alarm --alarm-name "$SITE_ALARM" \
  --alarm-description "https://$DOMAIN$HEALTH_PATH is not answering 200 (site down, or the database unreachable). Logs: $LOG_GROUP." \
  --namespace AWS/Route53 --metric-name HealthCheckStatus --dimensions Name=HealthCheckId,Value="$HEALTH_CHECK_ID" \
  --statistic Minimum --period 60 --evaluation-periods 2 --threshold 1 --comparison-operator LessThanThreshold \
  --treat-missing-data breaching --alarm-actions "$TOPIC_ARN" --ok-actions "$TOPIC_ARN" \
  --tags Key=Project,Value=animates

say "Log count $METRIC_NAMESPACE/$METRIC_NAME from \"failed for good\" lines in $LOG_GROUP"
aws logs put-metric-filter --log-group-name "$LOG_GROUP" --filter-name "$FILTER_NAME" \
  --filter-pattern '"failed for good"' \
  --metric-transformations metricName="$METRIC_NAME",metricNamespace="$METRIC_NAMESPACE",metricValue=1,defaultValue=0

say "Alarm $WORKER_ALARM: $WORKER_THRESHOLD or more jobs given up on within an hour"
aws cloudwatch put-metric-alarm --alarm-name "$WORKER_ALARM" \
  --alarm-description "The worker gave up on $WORKER_THRESHOLD or more jobs in an hour. Search $LOG_GROUP for \"failed for good\"." \
  --namespace "$METRIC_NAMESPACE" --metric-name "$METRIC_NAME" \
  --statistic Sum --period 3600 --evaluation-periods 1 --threshold "$WORKER_THRESHOLD" \
  --comparison-operator GreaterThanOrEqualToThreshold --treat-missing-data notBreaching \
  --alarm-actions "$TOPIC_ARN" --ok-actions "$TOPIC_ARN" --tags Key=Project,Value=animates

say "Done. Topic $TOPIC_ARN, health check $HEALTH_CHECK_ID, alarms $SITE_ALARM and $WORKER_ALARM."
