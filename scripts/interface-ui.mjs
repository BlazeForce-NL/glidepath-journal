import assert from "node:assert/strict";

// Run against the same loopback-only fixture as Sport, after checking second-screen revocation.
export async function checkInterface(page, base, width, expected) {
  await page.goto(base + "#/vandaag");
  const value = page.locator(".gp-hero .now-value");
  await value.waitFor();
  assert.equal(await value.innerText(), expected);
  await page.evaluate(() => document.fonts.ready);
  const mobile = width < 760;
  const nav = page.locator(mobile ? "#tabbar" : "#side");
  await nav.locator('[aria-current=page][data-section=today]').waitFor();
  assert.equal(await nav.locator('[aria-current=page]').count(), 1);
  assert.ok(await nav.locator('a[data-section]').evaluateAll(links =>
    links.every(link => link.offsetHeight >= 44 && link.scrollWidth <= link.clientWidth + 1)));

  if (mobile) {
    // Stretch a synthetic value in the DOM only. Keep both the unit and the
    // heart-rate control readable for wide values at increased text sizes.
    const overlap = await page.evaluate(() => {
      const reading = document.querySelector(".gp-hero .now-value");
      const original = reading.textContent, root = document.documentElement;
      const errors = [];
      reading.textContent = "12,7";
      for (const size of ["100%", "125%", "150%"]) {
        root.style.fontSize = size;
        const rect = name => document.querySelector(".gp-hero " + name).getBoundingClientRect();
        const unit = rect(".now-unit"), status = rect(".now-status"), panel = rect(".now-panel");
        if ((unit.bottom > status.top && unit.right > status.left) || status.right > panel.right + 1 ||
            root.scrollWidth > innerWidth + 1) errors.push(size);
      }
      root.style.removeProperty("font-size");
      reading.textContent = original;
      return errors;
    });
    assert.deepEqual(overlap, [], "value and unit must fit alongside the status or wrap");
  }

  const menu = page.locator("dialog.gp-menu[open]");
  const menuBtn = page.locator(".gp-menu-btn");
  await menuBtn.click();
  const field = menu.locator('input[type="search"]');
  await field.fill("kracht");
  await menu.locator('[data-task="kracht"]').waitFor();
  await field.fill("");
  await menu.locator('[data-appearance=light]').click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  assert.equal(await page.locator('meta[name=theme-color]').getAttribute("content"), "#f5f8fa");
  await menu.locator('[data-appearance=auto]').click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), width === 390 ? "dark" : "light");
  await page.keyboard.press("Escape");
  await menu.waitFor({state:"detached"});

  const open = page.locator(mobile ? ".tabbar .tab-add" : ".top-btn.primary");
  const log = page.locator("dialog.gp-log-menu[open]");
  await open.click();
  await log.locator('[data-task=meal]').waitFor();
  const grip = log.locator(".gp-grip");
  const settle = () => page.waitForFunction(() => document.querySelector(".gp-log-menu[open]")?.style.transform === "");
  await settle();
  if (mobile) {
    const box = await grip.boundingBox();
    const x = box.x + box.width / 2, y = box.y + 8;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 16);
    assert.ok(Math.abs((await grip.boundingBox()).y - box.y - 16) < 1);
    await page.mouse.up();
    await settle();
    assert.ok(Math.abs((await grip.boundingBox()).y - box.y) < 1);
    const height = (await log.boundingBox()).height;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + height * .65, {steps: 4});
    await page.mouse.up();
    await log.waitFor({state:"detached"});
    await page.emulateMedia({reducedMotion:"reduce"});
    await open.click();
    await log.waitFor();
    assert.equal(await log.evaluate(el => el.style.transform), "");
    assert.equal(await log.locator('[data-task=meal]').evaluate(el => getComputedStyle(el).transitionDuration), "0s");
  }
  await log.locator('[data-task=note]').click();
  const form = page.locator(".gp-log-form[open]");
  await form.locator("textarea").first().fill("Test");
  assert.equal(await form.locator(".gp-grip").count(), 0, "editors do not opt into drag-to-close");
  await form.locator(".gp-panel-head button").last().click();
  await form.waitFor({state:"detached"});
  assert.equal(await value.innerText(), expected);
}
