// 名前の決め方の正本は bin/name.mjs（bin が --serve の経路で名前を決めるのと同じ物を使う）。
export {
  NAME_KEY_LENGTH,
  NAME_KEY_SALT,
  buildServerName,
  nameKey,
  readMachineId,
  resolveServerName,
} from "../../../bin/name.mjs";
