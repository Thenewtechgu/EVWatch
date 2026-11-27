import { BLE_UUIDS } from "../config/thresholds";
import type { BleAckStatus, BleDeviceRef, WifiNetwork } from "../types";

/**
 * Clean, framework-agnostic BLE provisioning interface so this module
 * can be swapped with a React Native BLE implementation (e.g. react-native-ble-plx)
 * without changing any UI components.
 */
export interface IBleProvisioner {
  scan(): Promise<BleDeviceRef>;
  connect(device: BleDeviceRef): Promise<void>;
  readWifiList(): Promise<WifiNetwork[]>;
  sendCredentials(
    payload: { ssid: string; password: string; device_key: string },
    onStatus: (status: BleAckStatus) => void,
  ): Promise<void>;
  disconnect(): Promise<void>;
}

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== "undefined" && "bluetooth" in navigator;
}

class WebBluetoothProvisioner implements IBleProvisioner {
  private device: BluetoothDevice | null = null;
  private server: BluetoothRemoteGATTServer | null = null;
  private service: BluetoothRemoteGATTService | null = null;
  private statusUnsubscribe: (() => void) | null = null;

  async scan(): Promise<BleDeviceRef> {
    if (!isWebBluetoothSupported()) {
      throw new Error("Web Bluetooth is not supported in this browser.");
    }
    const btDevice = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_UUIDS.service] }],
      optionalServices: [BLE_UUIDS.service],
    });
    this.device = btDevice;
    return {
      id: btDevice.id,
      name: btDevice.name || btDevice.id,
    };
  }

  async connect(deviceRef: BleDeviceRef): Promise<void> {
    if (!this.device || this.device.id !== deviceRef.id) {
      throw new Error("Selected BLE device handle is no longer active.");
    }
    if (!this.device.gatt) {
      throw new Error("GATT server is unavailable on this device.");
    }
    this.server = await this.device.gatt.connect();
    this.service = await this.server.getPrimaryService(BLE_UUIDS.service);
  }

  async readWifiList(): Promise<WifiNetwork[]> {
    if (!this.service) {
      throw new Error("Not connected to ESP32 GATT service.");
    }
    const char = await this.service.getCharacteristic(BLE_UUIDS.wifiListCharacteristic);
    const value = await char.readValue();
    const raw = new TextDecoder().decode(value.buffer);
    const parsed = JSON.parse(raw) as WifiNetwork[] | { networks: WifiNetwork[] };
    const list = Array.isArray(parsed) ? parsed : parsed.networks || [];
    return list
      .filter((item) => Boolean(item.ssid))
      .sort((a, b) => (b.rssi ?? -99) - (a.rssi ?? -99));
  }

  async sendCredentials(
    payload: { ssid: string; password: string; device_key: string },
    onStatus: (status: BleAckStatus) => void,
  ): Promise<void> {
    if (!this.service) {
      throw new Error("Not connected to ESP32 GATT service.");
    }

    const statusChar = await this.service.getCharacteristic(BLE_UUIDS.statusCharacteristic);
    const writeChar = await this.service.getCharacteristic(
      BLE_UUIDS.credentialsWriteCharacteristic,
    );

    const parseAck = (rawText: string): BleAckStatus | null => {
      const normalized = rawText.trim().toLowerCase();
      if (normalized.includes("connected")) return "connected";
      if (normalized.includes("failed") || normalized.includes("error")) return "failed";
      if (normalized.includes("connecting")) return "connecting";
      return null;
    };

    const handler = (event: Event) => {
      const target = event.target as BluetoothRemoteGATTCharacteristic;
      if (!target.value) return;
      const text = new TextDecoder().decode(target.value.buffer);
      const ack = parseAck(text);
      if (ack) onStatus(ack);
    };

    await statusChar.startNotifications();
    statusChar.addEventListener("characteristicvaluechanged", handler);
    this.statusUnsubscribe = () => {
      statusChar.removeEventListener("characteristicvaluechanged", handler);
      statusChar.stopNotifications().catch(() => {});
    };

    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    await writeChar.writeValue(encoded);
    onStatus("connecting");
  }

  async disconnect(): Promise<void> {
    this.statusUnsubscribe?.();
    this.statusUnsubscribe = null;
    if (this.server?.connected) {
      this.server.disconnect();
    }
    this.service = null;
    this.server = null;
  }
}

export const bleClient: IBleProvisioner = new WebBluetoothProvisioner();
