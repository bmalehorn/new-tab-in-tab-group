import { getSettings, setSettings } from "./settings.ts";

const autoCloseAfterDays = document.getElementById(
  "autoCloseAfterDays"
) as HTMLInputElement;

const moveNewTabsToRegular = document.getElementById(
  "moveNewTabsToRegular"
) as HTMLInputElement;

const settings = await getSettings();
moveNewTabsToRegular.checked = settings.moveNewTabsToRegular;
moveNewTabsToRegular.addEventListener("change", () =>
  setSettings({ moveNewTabsToRegular: moveNewTabsToRegular.checked })
);

const days = settings.autoCloseAfterDays;
autoCloseAfterDays.value = days > 0 ? String(days) : "";
autoCloseAfterDays.addEventListener("input", () => {
  const value = autoCloseAfterDays.valueAsNumber;
  // Empty, 0, negative, or not a number all mean off.
  setSettings({ autoCloseAfterDays: value > 0 ? value : 0 });
});

const allowClipboard = document.getElementById(
  "allowClipboard"
) as HTMLButtonElement;
const clipboardAllowed = document.getElementById(
  "clipboardAllowed"
) as HTMLSpanElement;
const showClipboardAllowed = (allowed: boolean) => {
  allowClipboard.hidden = allowed;
  clipboardAllowed.hidden = !allowed;
};
showClipboardAllowed(
  await chrome.permissions.contains({ permissions: ["clipboardWrite"] })
);
allowClipboard.addEventListener("click", async () => {
  showClipboardAllowed(
    await chrome.permissions.request({ permissions: ["clipboardWrite"] })
  );
});

// The listeners above are only attached after the awaits, so tests wait for
// this before typing, or their input can land before anything listens.
document.body.dataset.ready = "true";
