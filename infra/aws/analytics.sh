#!/usr/bin/env bash
# Sets up the CloudWatch RUM app monitor that animates.world reports page views, errors,
# load times and a few product steps to.
#
#   bash infra/aws/analytics.sh
#
# Safe to rerun: it updates the monitor and its policy when they already exist.
# No cookies, so each page load is its own session. Browsers send events unsigned; a
# resource policy lets anyone put events into this one monitor and nothing else.
# Events are also kept in CloudWatch Logs (/aws/vendedlogs/RUMService_animates-web*)
# so Logs Insights can count them by campaign tag.
# Prints the monitor ID: put it in RUM_APP_MONITOR_ID in deploy.sh, then deploy.
set -euo pipefail

REGION="us-east-1"
NAME="animates-web"
DOMAIN="animates.world"
export AWS_REGION="$REGION" AWS_PAGER=""

ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
CONFIGURATION='{"AllowCookies":false,"EnableXRay":false,"SessionSampleRate":1,"Telemetries":["errors","performance"]}'

if aws rum get-app-monitor --name "$NAME" >/dev/null 2>&1; then
  echo "Updating app monitor $NAME"
  aws rum update-app-monitor --name "$NAME" --domain "$DOMAIN" \
    --app-monitor-configuration "$CONFIGURATION" --custom-events Status=ENABLED --cw-log-enabled
else
  echo "Creating app monitor $NAME"
  aws rum create-app-monitor --name "$NAME" --domain "$DOMAIN" \
    --app-monitor-configuration "$CONFIGURATION" --custom-events Status=ENABLED --cw-log-enabled \
    --tags Project=animates >/dev/null
fi

POLICY=$(cat <<JSON
{"Version":"2012-10-17","Statement":[{"Sid":"PublicPutRumEvents","Effect":"Allow","Principal":"*",
 "Action":"rum:PutRumEvents","Resource":"arn:aws:rum:$REGION:$ACCOUNT:appmonitor/$NAME"}]}
JSON
)
REVISION="$(aws rum get-resource-policy --name "$NAME" --query PolicyRevisionId --output text 2>/dev/null || true)"
if [ -n "$REVISION" ] && [ "$REVISION" != "None" ]; then
  aws rum put-resource-policy --name "$NAME" --policy-document "$POLICY" --policy-revision-id "$REVISION" >/dev/null
else
  aws rum put-resource-policy --name "$NAME" --policy-document "$POLICY" >/dev/null
fi

echo "App monitor ID: $(aws rum get-app-monitor --name "$NAME" --query AppMonitor.Id --output text)"
