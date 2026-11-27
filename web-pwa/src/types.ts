export type Device = { device_id: string; name: string | null };
export type Range = "hour" | "day" | "week" | "two_weeks";

export type Reading = {
  ts_epoch: number;
  r_temp: number | null;
  temp: number | null;
  mq135: number | null;
  tvocs: number | null;
  status: number | null;
  voltage: number | null;
  current: number | null;
  health: number | null;
};
