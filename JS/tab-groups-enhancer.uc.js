// ==UserScript==
// @name           Remove Folders from Groups Context Menu
// @version        1.0
// @description    Hides folders from the "Add Tabs to Group" context menu in Zen Browser
// @include        main
// ==/UserScript==

(function() {
  // FALLBACK: If Zen's internal folder flags change and the script misses some folders,
  // you can type their exact names in this list to manually hide them.
  // Example: ["My Folder", "Reading List"]
  const FOLDER_NAMES_TO_HIDE = [];

  window.addEventListener("popupshowing", (e) => {
    const popup = e.target;
    if (popup.tagName !== "menupopup") return;

    const parentMenu = popup.closest("menu");
    if (!parentMenu) return;

    const label = parentMenu.getAttribute("label");
    
    // Target the "Add Tabs to Group" submenu
    if (label === "Add Tabs to Group" || (parentMenu.id && parentMenu.id.includes("Group"))) {
      const items = popup.querySelectorAll("menuitem");
      
      items.forEach(item => {
        let isFolder = false;
        const itemLabel = item.getAttribute("label");
        const groupId = item.getAttribute("tab-group-id");

        // 1. Check open groups via gBrowser
        if (groupId && typeof gBrowser !== "undefined") {
          const group = gBrowser.getTabGroupById(groupId);
          if (group) {
            if (
              group.tagName.toLowerCase() === "zen-folder" ||
              group.isZenFolder === true ||
              group.getAttribute("is-folder") === "true"
            ) {
              isFolder = true;
            }
          }
        }

        // 2. Check saved groups if not resolved
        if (!isFolder && groupId && typeof SessionStore !== "undefined" && SessionStore.getSavedTabGroup) {
          const savedGroup = SessionStore.getSavedTabGroup(groupId);
          if (savedGroup) {
            if (
              savedGroup.isFolder === true ||
              savedGroup.isZenFolder === true ||
              savedGroup.type === "folder"
            ) {
              isFolder = true;
            }
          }
        }

        // 3. Check for known Zen DOM attributes/classes for folders directly on the menuitem
        if (
          item.getAttribute("is-folder") === "true" ||
          item.getAttribute("data-is-folder") === "true" ||
          item.getAttribute("type") === "folder" ||
          item.classList.contains("folder") ||
          item.classList.contains("zen-tab-folder")
        ) {
          isFolder = true;
        }

        // 4. Check internal JavaScript properties if any are attached
        const groupObj = item.tabGroup || item._tabGroup || item.zenGroup || item.group;
        if (groupObj && (groupObj.isFolder === true || groupObj.type === "folder" || groupObj.isZenFolder === true)) {
          isFolder = true;
        }

        // 5. Manual Fallback
        if (itemLabel && FOLDER_NAMES_TO_HIDE.includes(itemLabel)) {
          isFolder = true;
        }

        // If a folder is detected, hide it from the UI
        if (isFolder) {
          item.hidden = true;
          item.style.setProperty("display", "none", "important");
        }
      });
    }
  }, true); // Use capture phase to ensure we intercept it as it builds

  // Helper function to restore collapsed states from session store file on disk
  async function restoreCollapsedStates() {
    try {
      let path = PathUtils.join(PathUtils.profileDir, "zen-sessions.jsonlz4");
      if (await IOUtils.exists(path)) {
        let sessionData = await IOUtils.readJSON(path, { decompress: true });
        if (sessionData && sessionData.groups) {
          let collapsedGroupIds = new Set();
          for (let g of sessionData.groups) {
            if (g.collapsed) {
              collapsedGroupIds.add(g.id);
            }
          }
          
          let domGroups = document.querySelectorAll("tab-group, zen-folder");
          domGroups.forEach(g => {
            if (g.id && collapsedGroupIds.has(g.id)) {
              if (!g.collapsed) {
                g.collapsed = true;
              }
            }
          });
        }
      }
    } catch (e) {
      console.error("[TabGroupsEnhancer] Failed to manually restore collapsed states:", e);
    }
  }

  // Preserve tab group collapse state across browser restarts
  async function initTabGroupStatePreservation() {
    let sessionStoreObj = null;

    function getSessionStore() {
      if (sessionStoreObj) return sessionStoreObj;
      if (typeof SessionStore !== "undefined") {
        sessionStoreObj = SessionStore;
      } else {
        try {
          sessionStoreObj = ChromeUtils.importESModule(
            "resource:///modules/sessionstore/SessionStore.sys.mjs"
          ).SessionStore;
        } catch (e) {
          console.error("[TabGroupsEnhancer] Failed to import SessionStore:", e);
        }
      }
      return sessionStoreObj;
    }

    const store = getSessionStore();
    if (store && store.promiseAllWindowsRestored) {
      await store.promiseAllWindowsRestored;
      await restoreCollapsedStates();
      await new Promise(resolve => setTimeout(resolve, 3000));
    } else {
      await new Promise(resolve => setTimeout(resolve, 10000));
      await restoreCollapsedStates();
    }

    const saveState = () => {
      const store = getSessionStore();
      if (store) {
        if (typeof store.saveStateDelayed === "function") {
          store.saveStateDelayed(window);
        } else if (typeof store.setCustomWindowValue === "function") {
          store.setCustomWindowValue(window, "tab-groups-enhancer-dirty", Date.now().toString());
        }
      }
    };

    // 1. Listen to custom bubble events from tab-group
    window.addEventListener("TabGroupCollapse", (e) => {
      if (e.target && e.target.id) {
        saveState();
      }
    }, true);
    window.addEventListener("TabGroupExpand", (e) => {
      if (e.target && e.target.id) {
        saveState();
      }
    }, true);
    window.addEventListener("TabGroupUpdate", (e) => {
      if (e.target && e.target.id) {
        saveState();
      }
    }, true);

    // 2. Fallback MutationObserver to capture DOM attribute changes directly
    const targetNode = document.getElementById("tabbrowser-tabs") || (typeof gBrowser !== "undefined" && gBrowser.tabContainer);
    if (targetNode) {
      const observer = new MutationObserver((mutationsList) => {
        for (const mutation of mutationsList) {
          if (mutation.type === "attributes") {
            const el = mutation.target;
            if (el && el.tagName.toLowerCase() === "tab-group" && el.id) {
              if (mutation.attributeName === "collapsed" || mutation.attributeName === "label") {
                saveState();
              }
            }
          }
        }
      });

      observer.observe(targetNode, {
        attributes: true,
        subtree: true,
        attributeFilter: ["collapsed", "label"]
      });
    } else {
      console.error("[TabGroupsEnhancer] Failed to find tabbrowser-tabs element for MutationObserver");
    }
  }

  function getBoolPref(prefName, defaultValue) {
    try {
      return Services.prefs.getBoolPref(prefName);
    } catch (e) {
      return defaultValue;
    }
  }

  function closeGroupTabs(group) {
    const tabs = Array.from(group.querySelectorAll("tab")).filter(t => t.isConnected);
    if (tabs.length > 0 && typeof gBrowser !== "undefined") {
      gBrowser.removeTabs(tabs);
    }
  }

  function ungroupGroupTabs(group) {
    const tabs = Array.from(group.querySelectorAll("tab")).filter(t => t.isConnected);
    if (tabs.length > 0 && typeof gBrowser !== "undefined") {
      const ungroupApi = typeof gBrowser.ungroupTab === "function" ? gBrowser.ungroupTab.bind(gBrowser) : null;
      if (ungroupApi) {
        for (const tab of tabs) {
          try {
            ungroupApi(tab);
          } catch (e) {
            console.error("[TabGroupsEnhancer] Failed to ungroup tab:", e);
          }
        }
      }
    }
    if (group.isConnected) {
      try {
        group.remove();
      } catch (e) {
        console.error("[TabGroupsEnhancer] Failed to remove empty group element:", e);
      }
    }
  }

  let lastClickedTabGroup = null;
  document.addEventListener("contextmenu", (e) => {
    if (e.target?.closest?.("tab")) {
      lastClickedTabGroup = null;
    } else {
      lastClickedTabGroup = e.target?.closest?.("tab-group") || null;
    }
  }, true);

  function initContextMenu() {
    const toolbarMenu = document.getElementById("toolbar-context-menu");

    if (!toolbarMenu) {
      setTimeout(initContextMenu, 200);
      return;
    }

    // Create items for toolbar-context-menu
    const toolbarSeparator = document.createXULElement("menuseparator");
    toolbarSeparator.id = "tab-groups-enhancer-tb-separator";

    const toolbarCloseGroup = document.createXULElement("menuitem");
    toolbarCloseGroup.id = "tab-groups-enhancer-tb-close-group";
    toolbarCloseGroup.setAttribute("label", "Close Group");
    toolbarCloseGroup.addEventListener("command", () => {
      if (lastClickedTabGroup) closeGroupTabs(lastClickedTabGroup);
    });

    const toolbarUngroup = document.createXULElement("menuitem");
    toolbarUngroup.id = "tab-groups-enhancer-tb-ungroup";
    toolbarUngroup.setAttribute("label", "Ungroup");
    toolbarUngroup.addEventListener("command", () => {
      if (lastClickedTabGroup) ungroupGroupTabs(lastClickedTabGroup);
    });

    // Prepend to toolbar context menu so they are at the top
    toolbarMenu.prepend(toolbarSeparator);
    toolbarMenu.prepend(toolbarUngroup);
    toolbarMenu.prepend(toolbarCloseGroup);

    // Listen for popupshowing on toolbar-context-menu
    toolbarMenu.addEventListener("popupshowing", (e) => {
      if (e.target !== toolbarMenu) return;

      const showClose = lastClickedTabGroup && getBoolPref("pane-mod.tab-groups-enhancer.context-menu.close-group", true);
      const showUngroup = lastClickedTabGroup && getBoolPref("pane-mod.tab-groups-enhancer.context-menu.ungroup", true);

      toolbarCloseGroup.hidden = !showClose;
      toolbarUngroup.hidden = !showUngroup;
      toolbarSeparator.hidden = !showClose && !showUngroup;

      if (lastClickedTabGroup) {
        const label = lastClickedTabGroup.getAttribute?.("label") || "";
        const displayLabel = label ? ` "${label}"` : "";
        toolbarCloseGroup.setAttribute("label", `Close Group${displayLabel}`);
        toolbarUngroup.setAttribute("label", `Ungroup${displayLabel}`);
      }
    });

    toolbarMenu.addEventListener("popuphidden", (e) => {
      if (e.target === toolbarMenu) {
        lastClickedTabGroup = null;
      }
    });
  }

  function init() {
    initTabGroupStatePreservation();
    initContextMenu();
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    init();
  } else {
    window.addEventListener("DOMContentLoaded", init);
  }
})();
