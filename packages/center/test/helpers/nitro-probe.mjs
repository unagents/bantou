// `node --import` で先に読む。exit の時に、Nitro（.output の center の plugin）が読まれたかを stderr の最後の行に出す
process.on("exit", () => {
  process.stderr.write(`\nNITRO_LOADED=${globalThis[Symbol.for("bantou.center.nitro")] ? "yes" : "no"}\n`);
});
