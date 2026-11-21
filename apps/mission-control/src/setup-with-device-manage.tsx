import { DeviceManage, WorldSetup as CrewList, type MemberWorldView } from "./MakerPages.js";

/**
 * Test support. The Crew list now draws a short card per device; everything the old card held is drawn by
 * DeviceManage (and then by the Device_Page). Tests of that behaviour render both, so each assertion still reads
 * the whole of what an owner can see and change for a device.
 */
export function WorldSetup(props: Readonly<{ view: MemberWorldView; change: (path: string, method: string, body?: unknown) => Promise<boolean> }>) {
  const { view, change } = props;
  const waiting = view.smallWorld.mates.filter((mate) => mate.bodyDeviceId === null);
  return (
    <>
      <CrewList {...props} />
      <ul>
        {view.smallWorld.devices.map((device) => (
          <DeviceManage key={device.id} worldId={view.world.id} device={device} waiting={waiting} registry={view.registry} change={change}
            mate={device.mateId === null ? undefined : view.smallWorld.mates.find((mate) => mate.id === device.mateId)} />
        ))}
      </ul>
    </>
  );
}
