const service = "4fafc201-1fb5-459e-8fcc-c5c9c331914b";
const wifiList = "beb5483e-36e1-4688-b7f5-ea07361b26a8";
const credentials = "beb5483e-36e1-4688-b7f5-ea07361b26a9";
const status = "beb5483e-36e1-4688-b7f5-ea07361b26aa";
const deviceName = "beb5483e-36e1-4688-b7f5-ea07361b26ab";

type Characteristic = {
  readValue(): Promise<DataView>;
  writeValueWithResponse?(value: Uint8Array): Promise<void>;
};
type Gatt = {
  connected: boolean;
  connect(): Promise<Gatt>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<Characteristic> }>;
};
type Bluetooth = {
  requestDevice(options: { filters: { name: string }[]; optionalServices: string[] }): Promise<{ gatt?: Gatt }>;
};

const bluetooth = () => (navigator as Navigator & { bluetooth?: Bluetooth }).bluetooth;
export const supportsReconnect = () => window.isSecureContext && Boolean(bluetooth());
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readText(characteristic: Characteristic) {
  return decoder.decode(await characteristic.readValue()).trim();
}

export async function openDevice(deviceId: string, signal: AbortSignal) {
  const adapter = bluetooth();
  if (!adapter) throw new Error("Bluetooth unavailable");
  const picked = await adapter.requestDevice({ filters: [{ name: deviceId }], optionalServices: [service] });
  signal.throwIfAborted();
  const gatt = picked.gatt;
  if (!gatt) throw new Error("GATT unavailable");
  const close = () => { if (gatt.connected) gatt.disconnect(); };
  signal.addEventListener("abort", close, { once: true });
  try {
    await gatt.connect();
    signal.throwIfAborted();
    const provisioning = await gatt.getPrimaryService(service);
    if (await readText(await provisioning.getCharacteristic(deviceName)) !== deviceId) throw new Error("Wrong board");
    const networks = await provisioning.getCharacteristic(wifiList);
    const writer = await provisioning.getCharacteristic(credentials);
    const acknowledgement = await provisioning.getCharacteristic(status);
    if (!writer.writeValueWithResponse) throw new Error("GATT writes unavailable");

    return {
      close,
      connected: () => gatt.connected && !signal.aborted,
      async scan() {
        for (let attempt = 0; attempt < 12; attempt++) {
          signal.throwIfAborted();
          const value: unknown = JSON.parse(await readText(networks));
          if (Array.isArray(value) && value.length) {
            return [...new Set(value.flatMap((item): string[] => typeof item?.ssid === "string" && item.ssid ? [item.ssid] : []))];
          }
          await sleep(500);
        }
        return [];
      },
      async join(ssid: string, password: string, deviceKey: string) {
        signal.throwIfAborted();
        await writer.writeValueWithResponse!(encoder.encode(JSON.stringify({ ssid, password, device_key: deviceKey })));
        for (let attempt = 0; attempt < 45; attempt++) {
          signal.throwIfAborted();
          const value = await readText(acknowledgement);
          if (value === "connected") return;
          if (value === "failed") throw new Error("Wi-Fi join failed");
          await sleep(1000);
        }
        throw new Error("Wi-Fi join timed out");
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
