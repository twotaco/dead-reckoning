import { DevicePage, WorldSetup as CrewList, type MemberWorldView } from "./MakerPages.js";

/**
 * Test support. The Crew list draws a short card per device and each device's page draws everything else. Tests of
 * that behaviour render the list and every device's page together, so each assertion reads the whole of what an owner
 * can see and change for a device.
 */
export function WorldSetup(props: Readonly<{ view: MemberWorldView; change: (path: string, method: string, body?: unknown) => Promise<boolean> }>) {
  const { view, change } = props;
  return (
    <>
      <CrewList {...props} />
      {view.smallWorld.devices.map((device) => (
        <DevicePage key={device.id} view={view} deviceId={device.id} change={change} owner goBack={() => undefined} />
      ))}
    </>
  );
}
