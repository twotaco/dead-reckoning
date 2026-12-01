# animates.world: DNS, certificate and load balancer

How the public address `animates.world` reaches the `animates-web` service. Set up on 18 November 2026. This is operations setup, not a story, so it has no spec.

## What exists

| Piece | Where | Detail |
|---|---|---|
| Registrar | GoDaddy | Holds the domain. Its name servers are the four Route 53 ones below. Hostinger only hosted DNS before and now holds unused copies of four records. |
| Hosted zone | Route 53, account 223882168768 | `animates.world`, id `Z06676891FTU3SBAZY3DK`, tagged `project=animates` |
| Name servers | | `ns-336.awsdns-42.com`, `ns-1976.awsdns-55.co.uk`, `ns-1369.awsdns-43.org`, `ns-824.awsdns-39.net` |
| Certificate | ACM, us-east-1 | `animates.world`, DNS validated, `arn:aws:acm:us-east-1:223882168768:certificate/5dcc499e-49f4-4543-aba7-a549c94fd038` |
| Load balancer | `ecs-express-gateway-alb-3d33c825` | Created by ECS Express Mode for `animates-web`. One HTTPS listener (443), now with two certificates: Express Mode's own and the one above. |
| Listener rule | priority 44990 | Forwards to the service's two weighted target groups. Its host-header condition lists the Express address and `animates.world`. |
| Alias record | Route 53 | `animates.world` A, alias to the load balancer |

Records in the zone: the A alias; the ACM validation CNAME; the root `MX 1 smtp.google.com` (Google mail); and three CNAMEs `*._domainkey` to `*.dkim.amazonses.com` (Amazon SES DKIM for the verified identity `animates.world` in us-east-1). The mail and SES records came from the old DNS and must stay. On 1 December 2026 two TXT records were added: SPF at the root (`v=spf1 include:_spf.google.com include:amazonses.com ~all`) and DMARC at `_dmarc` (`v=DMARC1; p=none; rua=mailto:hello@animates.world`).

## Why the rule is edited and not copied

The rule forwards to two target groups with weights 0 and 100, and Express Mode appears to swap the weights on each deployment. A second rule pointing at one fixed target group would break after a deploy. So `animates.world` is a second value in the existing rule's host-header condition.

## After every deploy: check the host is still on the rule

Express Mode manages that rule, so a deploy might rewrite its condition. After a deploy, run:

```bash
aws elbv2 describe-rules --region us-east-1 \
  --listener-arn arn:aws:elasticloadbalancing:us-east-1:223882168768:listener/app/ecs-express-gateway-alb-3d33c825/181a720f6340c78c/14c0079ae444f998 \
  --query "Rules[?Priority=='44990'].Conditions[0].HostHeaderConfig.Values" --output json
```

If `animates.world` is missing, put it back:

```bash
aws elbv2 modify-rule --region us-east-1 \
  --rule-arn arn:aws:elasticloadbalancing:us-east-1:223882168768:listener-rule/app/ecs-express-gateway-alb-3d33c825/181a720f6340c78c/14c0079ae444f998/4310f29b005ce002 \
  --conditions '[{"Field":"host-header","HostHeaderConfig":{"Values":["an-ba0f4766fd634602b6984d2e49017130.ecs.us-east-1.on.aws","animates.world"]}}]'
```

Check it with `curl -s -o /dev/null -w "%{http_code}\n" -X POST https://animates.world/mcp -d '{}'`: 400 or 401 means the host reaches the service, and 404 means the rule lost the host.

## The public origin: both addresses work

`/mcp` accepts a request whose Host is the host of `ANIMATES_PUBLIC_ORIGIN` or of any origin in `ANIMATES_ALSO_ACCEPTED_ORIGINS` (comma separated). `deploy.sh` sets the first to `https://animates.world`, which the connection screen and the install page show, and the second to the service's own long address. So a connection set up with the long address keeps working, and nobody has to change anything on a cutover day. Any other Host is still refused with `bad_host`.

Supabase Auth needs `https://animates.world/**` among its redirect URLs (done on 18 November).

## Undo

1. Set `PUBLIC_ORIGIN` back to the Express address in `deploy.sh`, clear `ALSO_ACCEPTED_ORIGINS`, and deploy.
2. Remove `animates.world` from the rule's host-header condition, delete the A alias and remove the certificate from the listener (`aws elbv2 remove-listener-certificates`).
3. Point the registrar's name servers back to the previous ones (`ns1.dns-parking.com`, `ns2.dns-parking.com`), after re-adding the mail and DKIM records at Hostinger.

This AWS account also holds other projects. Touch only the resources named here.
