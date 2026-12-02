import { getNextTab } from "./getNextTab.ts";
import {
  findBarrier,
  findStaleTabs,
  groupedAfterCreation,
  NEW_BARRIER_TITLE,
  shouldMoveNewTab,
} from "./barrier.ts";
import { getSettings } from "./settings.ts";

// "commands": {
//   "swap-right": {
//     "suggested_key": {
//       "default": "Ctrl+Right"
//     },
//     "description": "Reorder tab to the right"
//   },
//   "swap-left": {
//     "suggested_key": {
//       "default": "Ctrl+Left"
//     },
//     "description": "Reorder tab to the left"
//   },
//   "swap-right-skipping-tab-groups": {
//     "description": "Reorder tab to the right, skipping tab groups"
//   },
//   "swap-left-skipping-tab-groups": {
//     "description": "Reorder tab to the left, skipping tab groups"
//   },
//   "collapse-group": {
//     "description": "Collapse tab group"
//   },
//   "focus-right": {
//     "description": "Move focus right"
//   },
//   "focus-left": {
//     "description": "Move focus left"
//   },
//   "focus-left-into-group": {
//     "description": "Move focus left into tab group"
//   },
//   "focus-right-into-group": {
//     "description": "Move focus right into tab group"
//   },
//   "focus-to-next-group-or-tab-right": {
//     "description": "Move focus to next tab group or tab on the right, collapsing current tab group"
//   },
//   "focus-to-next-group-or-tab-left": {
//     "description": "Move focus to next tab group or tab on the left, collapsing current tab group"
//   },
//   "rename-tab-group": {
//     "description": "Rename tab group"
//   },
//   "create-tab-group": {
//     "description": "Create tab group"
//   },
//   "swap-group-right": {
//     "description": "Reorder tab group to the right"
//   },
//   "swap-group-left": {
//     "description": "Reorder tab group to the left"
//   },
//   "new-tab-in-group": {
//     "description": "Open New Tab in Group",
//     "suggested_key": {
//       "default": "Ctrl+Shift+Y",
//       "mac": "Command+Shift+Y"
//     }
//   }

export const handleCommand = async (command: string) => {
  const currentTabs = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  const currentTab = currentTabs[0];
  if (currentTab?.id === undefined) {
    return;
  }
  const currentTabId = currentTab.id;

  const tabs = await chrome.tabs.query({
    currentWindow: true,
  });
  const tabGroups = await chrome.tabGroups.query({});

  if (command === "new-tab-in-group") {
    const newTab = await createTab({ index: currentTab.index + 1 });
    // no current group
    if (currentTab.groupId === -1) {
      return;
    }
    if (newTab.id === undefined) {
      return;
    }
    await chrome.tabs.group({ tabIds: newTab.id, groupId: currentTab.groupId });
  } else if (command === "swap-right" || command === "swap-left") {
    const direction = command === "swap-right" ? 1 : -1;
    const { nextTab, skipped } = getNextTab(tabs, tabGroups, currentTab.index, direction);
    if (!nextTab) {
      await chrome.tabs.ungroup(currentTabId);
      if (skipped) {
        // if you skipped a collapsed tab group, I still want to swap to the far left / right
        if (direction === -1) {
          await chrome.tabs.move(currentTabId, { index: 0 });
        } else {
          await chrome.tabs.move(currentTabId, { index: tabs.length });
        }
      }
    } else if (currentTab.groupId === -1 && nextTab.groupId !== -1) {
      // Only change this tab to the same group as the next tab.
      // This way, you can position the tab at the start of the tab group.
      await chrome.tabs.group({
        tabIds: currentTabId,
        groupId: nextTab.groupId,
      });
    } else if (currentTab.groupId !== nextTab.groupId) {
      await chrome.tabs.ungroup(currentTabId);
    } else if (skipped) {
      // for some reason, this was skipping over 1 extra tab each time.
      // Undo this by subtracting the direction.
      await chrome.tabs.move(currentTabId, {
        index: nextTab.index - direction,
      });
    } else {
      // Swap the tab with the next tab.
      await chrome.tabs.move(currentTabId, { index: nextTab.index });
    }
  } else if (
    command === "focus-right-into-group" ||
    command === "focus-left-into-group"
  ) {
    const direction = command === "focus-right-into-group" ? 1 : -1;
    const { nextTab } = getNextTab(tabs, tabGroups, currentTab.index, direction);
    if (nextTab?.id === undefined) {
      return;
    }
    await chrome.tabs.update(nextTab.id, { active: true });
  } else if (command === "focus-right" || command === "focus-left") {
    // Like Chrome's own ⌘⇧] / ⌘⇧[, wraps around at the ends, but also skips
    // collapsed groups.
    const direction = command === "focus-right" ? 1 : -1;
    let { nextTab } = getNextTab(tabs, tabGroups, currentTab.index, direction);
    if (!nextTab) {
      const start = direction === 1 ? -1 : tabs.length;
      ({ nextTab } = getNextTab(tabs, tabGroups, start, direction));
    }
    if (nextTab?.id === undefined) {
      return;
    }
    await chrome.tabs.update(nextTab.id, { active: true });
  } else if (command === "new-tab-after-separator") {
    // These two command names predate the barrier. Chrome stores users'
    // shortcuts by command name, so renaming them would unbind them.
    await newRegularTab(tabs, tabGroups);
  } else if (command === "move-across-separator") {
    await toggleSticky(currentTabId, tabs, tabGroups);
  } else {
    throw new Error(`unimplemented command: ${command}`);
  }
};

// Tabs this extension creates are already where they belong, so the
// tabs.onCreated listener below leaves them alone. onCreated can fire before
// tabs.create resolves, so the listener waits for pending creates to finish.
const extensionTabIds = new Set<number>();
let pendingCreates: Promise<unknown> = Promise.resolve();
const createTab = (properties: chrome.tabs.CreateProperties) => {
  const created = chrome.tabs.create(properties).then((tab) => {
    if (tab.id !== undefined) {
      extensionTabIds.add(tab.id);
    }
    return tab;
  });
  pendingCreates = Promise.all([pendingCreates, created]);
  return created;
};

// Returns the barrier, first creating one at the far right if there isn't
// one, so every existing tab is a regular tab: a collapsed "———" group holding
// a blank tab. Also returns the window's tabs, re-read if the barrier was just
// created.
const ensureBarrier = async (
  tabs: chrome.tabs.Tab[],
  tabGroups: chrome.tabGroups.TabGroup[]
) => {
  const barrier = findBarrier(tabs, tabGroups);
  if (barrier) {
    return { barrier, tabs };
  }
  const placeholder = await createTab({ url: "about:blank", active: false });
  const groupId = await chrome.tabs.group({ tabIds: placeholder.id! });
  await chrome.tabGroups.update(groupId, {
    title: NEW_BARRIER_TITLE,
    collapsed: true,
  });
  return {
    barrier: { groupId, start: placeholder.index, end: placeholder.index },
    tabs: await chrome.tabs.query({ currentWindow: true }),
  };
};

// Opens a tab just left of the barrier, as the newest regular tab.
const newRegularTab = async (
  tabs: chrome.tabs.Tab[],
  tabGroups: chrome.tabGroups.TabGroup[]
) => {
  const { barrier } = await ensureBarrier(tabs, tabGroups);
  const newTab = await createTab({ index: barrier.start });
  // A tab created at the edge of a group can land inside it.
  if (newTab.id !== undefined && newTab.groupId !== -1) {
    await chrome.tabs.ungroup(newTab.id);
  }
};

// Makes the selected tabs sticky by moving them to just right of the barrier,
// or if the active tab is already sticky, makes them regular by moving them to
// just left of it. A selected tab in a group brings its whole group along, so
// the group stays together.
const toggleSticky = async (
  currentTabId: number,
  windowTabs: chrome.tabs.Tab[],
  tabGroups: chrome.tabGroups.TabGroup[]
) => {
  const { barrier, tabs } = await ensureBarrier(windowTabs, tabGroups);
  const currentTab = tabs.find((tab) => tab.id === currentTabId)!;
  const units: Unit[] = [];
  const seenGroups = new Set<number>();
  for (const tab of [...tabs].sort((a, b) => a.index - b.index)) {
    if (
      !tab.highlighted ||
      tab.pinned ||
      tab.id === undefined ||
      tab.groupId === barrier.groupId
    ) {
      continue;
    }
    if (tab.groupId === -1) {
      units.push({ tabId: tab.id });
    } else if (!seenGroups.has(tab.groupId)) {
      seenGroups.add(tab.groupId);
      units.push({ groupId: tab.groupId });
    }
  }

  if (currentTab.index < barrier.start) {
    for (const unit of [...units].reverse()) {
      await moveRightOfBarrier(unit, barrier.groupId);
    }
  } else {
    for (const unit of units) {
      await moveLeftOfBarrier(unit, barrier.groupId);
    }
  }
};

// What moves across the barrier: a lone tab, or a whole tab group.
type Unit = { tabId: number } | { groupId: number };

// Each move shifts the barrier, so look it up again every time.
const groupRange = async (groupId: number) => {
  const indexes = (await chrome.tabs.query({ groupId })).map((tab) => tab.index);
  return { start: Math.min(...indexes), end: Math.max(...indexes) };
};

const unitRange = async (unit: Unit) => {
  if ("groupId" in unit) {
    return groupRange(unit.groupId);
  }
  const { index } = await chrome.tabs.get(unit.tabId);
  return { start: index, end: index };
};

// `index` is where the unit's first tab ends up, as in tabs.move.
const moveUnit = async (unit: Unit, index: number) => {
  if ("groupId" in unit) {
    await chrome.tabGroups.move(unit.groupId, { index });
  } else {
    await chrome.tabs.move(unit.tabId, { index });
  }
};

const moveRightOfBarrier = async (unit: Unit, barrierGroupId: number) => {
  const barrier = await groupRange(barrierGroupId);
  const { start, end } = await unitRange(unit);
  // If the unit is left of the barrier, removing it shifts the barrier left.
  const size = end - start + 1;
  await moveUnit(unit, start < barrier.start ? barrier.end - size + 1 : barrier.end + 1);
};

const moveLeftOfBarrier = async (unit: Unit, barrierGroupId: number) => {
  const barrier = await groupRange(barrierGroupId);
  const { start, end } = await unitRange(unit);
  const size = end - start + 1;
  await moveUnit(unit, start < barrier.start ? barrier.start - size : barrier.start);
};

export const closeStaleTabs = async (now = Date.now()) => {
  const { autoCloseAfterDays } = await getSettings();
  if (!(autoCloseAfterDays > 0)) {
    return;
  }
  const maxAgeMs = autoCloseAfterDays * 24 * 60 * 60 * 1000;
  const windows = await chrome.windows.getAll({ populate: true });
  const tabGroups = await chrome.tabGroups.query({});
  const staleIds = windows
    .flatMap((window) => findStaleTabs(window.tabs ?? [], tabGroups, now, maxAgeMs))
    .map((tab) => tab.id)
    .filter((id) => id !== undefined);
  if (staleIds.length > 0) {
    await chrome.tabs.remove(staleIds);
  }
};

const CLIPBOARD_PERMISSION: chrome.permissions.Permissions = {
  permissions: ["clipboardWrite"],
};

// clipboardWrite is optional so that updating doesn't disable the extension
// for existing users until they accept a new permission warning. Track whether
// it's granted, so copyUrl can ask for it before awaiting anything:
// permissions.request only works during the key press's user gesture.
let canCopy = false;
const updateCanCopy = async () => {
  canCopy = await chrome.permissions.contains(CLIPBOARD_PERMISSION);
};
updateCanCopy();
chrome.permissions.onAdded.addListener(updateCanCopy);
chrome.permissions.onRemoved.addListener(updateCanCopy);

const copyToClipboard = async (text: string) => {
  if (!(await chrome.offscreen.hasDocument())) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: [chrome.offscreen.Reason.CLIPBOARD],
      justification: "Copy the current tab's URL",
    });
  }
  const copied = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "copy",
    text,
  });
  if (!copied) {
    throw new Error("copying to the clipboard failed");
  }
};

// `tab` comes from the command event. Its url is only set because pressing
// the shortcut grants activeTab.
export const copyUrl = async (tab?: chrome.tabs.Tab) => {
  const url = tab?.url;
  if (!url) {
    return;
  }
  if (!canCopy) {
    try {
      if (!(await chrome.permissions.request(CLIPBOARD_PERMISSION))) {
        return;
      }
    } catch {
      // Not in a user gesture. The options page has a button to allow it.
      await chrome.runtime.openOptionsPage();
      return;
    }
    canCopy = true;
  }
  await copyToClipboard(url);
};

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "copy-url") {
    copyUrl(tab);
  } else {
    handleCommand(command);
  }
});

// When Chrome starts, session restore recreates every tab, which must not be
// moved. Ignore new tabs for a little while after startup.
const STARTUP_GRACE_MS = 15_000;
chrome.runtime.onStartup.addListener(() =>
  chrome.storage.session.set({ startedAt: Date.now() })
);
const isStartingUp = async () => {
  const { startedAt } = await chrome.storage.session.get("startedAt");
  return typeof startedAt === "number" && Date.now() - startedAt < STARTUP_GRACE_MS;
};

export const moveNewTab = async (tab: chrome.tabs.Tab) => {
  await pendingCreates;
  if (tab.id === undefined || extensionTabIds.delete(tab.id)) {
    return;
  }
  if (!(await getSettings()).moveNewTabsToRegular || (await isStartingUp())) {
    return;
  }
  const tabs = await chrome.tabs.query({ windowId: tab.windowId });
  const tabGroups = await chrome.tabGroups.query({ windowId: tab.windowId });
  // The tab may have moved since the event, so use its current state.
  const current = tabs.find((other) => other.id === tab.id);
  if (
    !current ||
    groupedAfterCreation(tab, current) ||
    !shouldMoveNewTab(current, tabs, tabGroups)
  ) {
    return;
  }
  const barrier = findBarrier(tabs, tabGroups)!;
  if (current.groupId !== -1) {
    await chrome.tabs.ungroup(tab.id);
  }
  // Moving a grouped tab out of its group ungroups it, so check nothing
  // grouped it while we were busy.
  if ((await chrome.tabs.get(tab.id)).groupId !== -1) {
    return;
  }
  await moveLeftOfBarrier({ tabId: tab.id }, barrier.groupId);
};
chrome.tabs.onCreated.addListener(moveNewTab);

const CLOSE_STALE_TABS_ALARM = "close-stale-tabs";
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CLOSE_STALE_TABS_ALARM) {
    closeStaleTabs();
  }
});
// The service worker restarts often. Recreating the alarm each time would
// reset its timer, so only create it if it's missing.
chrome.alarms.get(CLOSE_STALE_TABS_ALARM).then((alarm) => {
  if (!alarm) {
    chrome.alarms.create(CLOSE_STALE_TABS_ALARM, { periodInMinutes: 60 });
  }
});

// Keyboard shortcuts can't be pressed from automated tests, and the tests
// can't wait a week, so the browser tests call these directly from the service
// worker. See tests/extension.spec.ts.
Object.assign(globalThis, { handleCommand, closeStaleTabs, copyUrl });
