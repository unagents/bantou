// Choosing in a native <select> with the keyboard alone, on every OS.
// On Linux / Windows (and in phone emulation) the arrows move the value. On macOS they open the OS's own menu, which is outside the
// page: no spec can see or drive it, and a bare <select> behaves the same. Typing an option's name works everywhere.
/* eslint-disable @typescript-eslint/no-explicit-any */
/** Whether the arrow keys move a bare `<select>` in this browser (asked of the browser itself, on a page of its own). */
export async function arrowsMoveSelects(page: any): Promise<boolean> {
  const p = await page.context().newPage();
  try {
    await p.setContent("<select><option value=a>a</option><option value=b>b</option></select>");
    await p.locator("select").focus();
    await p.keyboard.press("ArrowDown");
    return (await p.locator("select").inputValue()) === "b";
  } finally {
    await p.close();
  }
}
/**
 * Focus `select` and choose the option whose value is `value` with the keyboard alone: with the arrows (`downs` presses, from the state the
 * select is in) where they move selects, then by typing the option's name (`label`); the arrows' result is checked before the typing.
 */
export async function chooseByKeyboard(page: any, expect: any, select: any, o: { arrows: boolean; downs: number; value: string; label: string; other?: { value: string; label: string } }): Promise<void> {
  await select.focus();
  if (o.arrows) {
    for (let i = 0; i < o.downs; i++) await page.keyboard.press("ArrowDown");
    await expect(select).toHaveValue(o.value);
    if (!o.other) return;
    // the typing too: away to another option and back with the arrows
    await page.keyboard.type(o.other.label);
    await expect(select).toHaveValue(o.other.value);
    await page.keyboard.press("ArrowDown");
  } else await page.keyboard.type(o.label);
  await expect(select).toHaveValue(o.value);
}
