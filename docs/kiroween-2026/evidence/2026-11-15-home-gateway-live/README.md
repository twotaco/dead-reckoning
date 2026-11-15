# Home gateway, first live run (15 November 2026)

A Tapo C520WS on the deck, which can't reach Animates itself, became Deep Focus's body through a gateway on the owner's Mac.

- `01-gateway-online.png`: the Mac paired as "Study Mac", online, speaking `rtsp-onvif@1`.
- `02-deck-cam-reached-through-gateway.png`: the Deck cam reached through Study Mac, with its motion and still senses tested against the real camera.
- `03-channel-first-pictures.md`: the Channel at 14:07, when motion pictures first reached Deep Focus.

What the live run found, and fixed:

1. The installer's background service couldn't find ffmpeg from Homebrew.
2. A motion listener that failed after subscribing never unsubscribed, so retries filled the camera's few subscription slots and locked the gateway out. Fixed in gateway 0.1.1.
3. The camera reports "motion stopped" between moments of one visit, so one visit became twelve motion pictures and flooded the Channel. The spec's episode rule was changed so only a gap without motion ends an episode. Fixed in gateway 0.1.2.
4. The camera serves only one motion listener at a time and hangs up on any other at once, which a probe with nothing else connected confirmed. A gateway stopped mid-wait by a restart or an update left its listener holding that one slot for up to two minutes. The gateway now gives it back when it is stopped. Fixed in gateway 0.1.3.
