export type Device = { device_id: string; name: string | null; is_owner: boolean; can_control_charger: boolean };
export type Range = "hour" | "day" | "week" | "two_weeks";

export type Reading = {
  ts_epoch: number;
  source?: "ble" | "direct";
  timestampSource?: "server" | "device";
  r_temp: number | null;
  temp: number | null;
  mq135: number | null;
  tvocs: number | null;
  status: number | null;
  voltage: number | null;
  current: number | null;
  health: number | null;
};
