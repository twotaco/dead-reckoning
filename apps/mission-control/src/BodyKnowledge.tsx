/**
 * A Mate learns its own Body: what a device's Mate has learned by using its own Body, each with the capability it is
 * about, its own words, when it learned it and a picture it cites. Every member sees it; only the owner removes one.
 */
import { Thumb } from "./CameraSteering.js";
import { Fold } from "./DevicePage.js";
import { formatWhen, type WorldView } from "./Platform.js";

type Device = WorldView["smallWorld"]["devices"][number];
type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

export function BodyKnowledge({ device, mateName, owner, change }: Readonly<{
  device: Device; mateName: string | undefined; owner: boolean; change: Change;
}>) {
  const facts = device.bodyKnowledge;
  if (facts == null || mateName === undefined) return null;
  const title = `What ${mateName} has learned about its Body`;
  return (
    <Fold title={title} hint="What it found out by using its own Body" label={title} className="device-section">
      {facts.length === 0
        ? <p className="muted">Nothing yet. What {mateName} finds out by using its Body shows here, with a picture that showed it.</p>
        : (
          <ul className="body-facts" aria-label={`What ${mateName} has learned`}>
            {facts.map((fact) => (
              <li key={fact.id} className="body-fact">
                {fact.pictureUrl !== null && <Thumb url={fact.pictureUrl} alt={`What ${mateName} saw`} />}
                <div className="view-caption">
                  <strong>{fact.label}</strong>
                  <span>{fact.fact}</span>
                  <span className="muted">Learned {formatWhen(fact.learnedAt)}</span>
                  {owner && (
                    <span className="view-tools">
                      <button type="button" className="link-button" aria-label={`Remove what ${mateName} learned: ${fact.fact}`}
                        title={`${mateName} stops holding this, and may learn it again.`}
                        onClick={() => { void change(`/devices/${device.id}/body-facts/${fact.id}`, "DELETE"); }}>Remove</button>
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
    </Fold>
  );
}
