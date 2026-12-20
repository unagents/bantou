// 偽の CLI が自分で終わるための物（Linux・macOS 共通）。①親の process が替わったら（親が居なくなったら）終わる ②上限の時間でも終わる。timer は unref（本来の終わりを妨げない）。
const ppid0 = process.ppid;
const watch = setInterval(() => { if (process.ppid !== ppid0) process.exit(0); }, 1000);
watch.unref();
setTimeout(() => process.exit(0), Number(process.env.FAKE_MAX_MS ?? 180_000)).unref();
