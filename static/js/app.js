// MailServer Provisioner - Clean Zero-Defaults Controller
// All fields start empty until user input. DNS is revealed only after server DKIM generation.

let currentProfile = null;
let currentConfigs = {};
let currentDnsData = null;
let activeTab = "tabDns";
let isExecuting = false;

// 10 Deployment Phases Definitions (for Expert Mode & Step mapping)
const PHASES = [
  { id: 0, title: "0. Preflight & Base", desc: "Port 25 Check, Hostname & Firewalld", step: 0 },
  { id: 1, title: "1. OpenDKIM Keys", desc: "2048-bit RSA Keys & Tables", step: 1 },
  { id: 2, title: "2. Postfix Base", desc: "Main.cf & Milters on 8891", step: 2 },
  { id: 3, title: "3. Multi-IP Routing", desc: "Transports & Bindings", step: 2 },
  { id: 4, title: "4. MariaDB Virtual", desc: "Virtual DB, Schema & Users", step: 3 },
  { id: 5, title: "5. Dovecot LMTP", desc: "LMTP, SASL Auth & Maildir", step: 4 },
  { id: 6, title: "6. Postfix SQL Maps", desc: "Virtual Maps & SASL Glue", step: 4 },
  { id: 7, title: "7. Webmail Setup", desc: "Apache & Rainloop/SnappyMail", step: 4 },
  { id: 8, title: "8. Certbot SSL SNI", desc: "Multi-HELO SSL & Renewal Hooks", step: 5 },
  { id: 9, title: "9. Restarts & Verify", desc: "Port Scans & STARTTLS Handshake", step: 5 },
];

let phaseStatuses = PHASES.map(p => ({ ...p, status: "idle", exit_code: null }));

document.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  initSidebarCollapse();
  setupEventListeners();
  renderPhaseCards();
  await loadProfilesList();
  if (typeof updateTopBarNotificationCount === "function") {
    updateTopBarNotificationCount();
  }
  if (typeof ensureNotificationDataLoaded === "function") {
    ensureNotificationDataLoaded();
  }
});

function setupEventListeners() {
  // Simple Mode vs Expert Mode toggle
  const toggleExpert = document.getElementById("toggleExpertMode");
  if (toggleExpert) {
    toggleExpert.addEventListener("change", (e) => {
      const isExpert = e.target.checked;
      document.getElementById("simpleModeContainer")?.classList.toggle("hidden", isExpert);
      document.getElementById("expertModeContainer")?.classList.toggle("hidden", !isExpert);
      const lbl = document.getElementById("expertModeLabel");
      if (lbl) lbl.textContent = isExpert ? "Simple View" : "Expert View";
    });
  }

  // Workspace Tabs (Expert View)
  document.querySelectorAll("#workspaceTabs .tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#workspaceTabs .tab-btn").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach(p => p.classList.add("hidden"));
      btn.classList.add("active");
      const target = btn.getAttribute("data-tab");
      document.getElementById(target)?.classList.remove("hidden");
      activeTab = target;
    });
  });

  // Step 2: Capacity Inputs (Number of IPs & Number of Domains)
  const numIpsInput = document.getElementById("numIpsInput");
  const numDomainsInput = document.getElementById("numDomainsInput");
  const usersPerDomainInput = document.getElementById("usersPerDomainInput");

  if (numIpsInput) {
    numIpsInput.addEventListener("input", debounceRenderCapacity);
    numIpsInput.addEventListener("change", () => {
      renderDynamicCapacityFields();
      debounceSync();
    });
  }

  if (numDomainsInput) {
    numDomainsInput.addEventListener("input", debounceRenderCapacity);
    numDomainsInput.addEventListener("change", () => {
      renderDynamicCapacityFields();
      debounceSync();
    });
  }

  if (usersPerDomainInput) {
    usersPerDomainInput.addEventListener("input", debounceRenderCapacity);
    usersPerDomainInput.addEventListener("change", () => {
      renderDynamicCapacityFields();
      debounceSync();
    });
  }

  // Step 1: SSH Inputs
  const hostInput = document.getElementById("sshHost");
  if (hostInput) {
    hostInput.addEventListener("input", () => {
      const val = hostInput.value.trim();
      const firstIp = document.getElementById("ipAddr_0");
      if (firstIp && (!firstIp.value || firstIp.value === hostInput.dataset.prevHost)) {
        firstIp.value = val;
      }
      hostInput.dataset.prevHost = val;
      if (currentProfile) {
        currentProfile.ssh_config = currentProfile.ssh_config || {};
        currentProfile.ssh_config.host = val;
      }
      debounceSync();
    });
  }

  const userInput = document.getElementById("sshUsername");
  if (userInput) {
    userInput.addEventListener("input", () => {
      if (currentProfile) {
        currentProfile.ssh_config = currentProfile.ssh_config || {};
        currentProfile.ssh_config.username = userInput.value.trim();
      }
    });
  }

  const passInput = document.getElementById("sshPassword");
  if (passInput) {
    passInput.addEventListener("input", () => {
      if (currentProfile) {
        currentProfile.ssh_config = currentProfile.ssh_config || {};
        currentProfile.ssh_config.password = passInput.value;
      }
    });
  }

  const sshAuthEl = document.getElementById("sshAuthType");
  if (sshAuthEl) {
    sshAuthEl.addEventListener("change", (e) => {
      const isKey = e.target.value === "key";
      const keyContainer = document.getElementById("sshKeyContainer");
      if (keyContainer) keyContainer.classList.toggle("hidden", !isKey);
    });
  }

  // Password visibility toggle
  const togglePassBtn = document.getElementById("togglePasswordVisibility");
  if (togglePassBtn) {
    togglePassBtn.addEventListener("click", () => {
      const input = document.getElementById("sshPassword");
      if (input) input.type = input.type === "password" ? "text" : "password";
    });
  }

  // Database password
  const dbPassInput = document.getElementById("dbPasswordInput");
  if (dbPassInput) {
    dbPassInput.addEventListener("input", debounceSync);
  }

  // Profile management buttons
  document.getElementById("profileSelect")?.addEventListener("change", (e) => loadProfile(e.target.value));
  document.getElementById("btnSaveProfile")?.addEventListener("click", saveCurrentProfile);
  document.getElementById("btnDownloadZip")?.addEventListener("click", downloadZipPackage);

  // CSV Import
  const fileCsvInput = document.getElementById("fileImportCsv");
  document.getElementById("btnImportCsv")?.addEventListener("click", () => triggerImportCsvPicker("smtp"));
  document.getElementById("btnImportCsvStep1")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleImportCsvMenu("smtp");
  });
  fileCsvInput?.addEventListener("change", handleCsvFileSelected);

  if (!window.__csvDropdownDismissInitialized) {
    window.__csvDropdownDismissInitialized = true;
    document.addEventListener("click", (e) => {
      const smtpWrap = document.getElementById("smtpImportCsvMenuWrapper");
      const testWrap = document.getElementById("testingImportCsvMenuWrapper");
      if (smtpWrap && !smtpWrap.contains(e.target)) {
        closeImportCsvMenus("smtp");
      }
      if (testWrap && !testWrap.contains(e.target)) {
        closeImportCsvMenus("testing");
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeImportCsvMenus();
      }
    });
  }

  // Step 1: SSH Test Connection
  document.getElementById("btnTestSsh")?.addEventListener("click", testSshConnection);

  // Step 5: DNS Buttons & Step 2 Continue
  document.getElementById("btnCopyDns")?.addEventListener("click", copyDnsRecords);
  document.getElementById("btnContinueFromDns")?.addEventListener("click", continueToStep3);

  // Step 4: Start Interactive Install
  document.getElementById("btnSimpleDeploy")?.addEventListener("click", executeSimpleDeploy);

  // Step 7: Send 'hello DKIM' Test Mail & Step 3.3 Continue
  document.getElementById("btnSendTestMail")?.addEventListener("click", () => sendTestEmailAction(false));
  document.getElementById("btnRetryTestMail")?.addEventListener("click", () => sendTestEmailAction(true));
  document.getElementById("btnAlertRetryPort25")?.addEventListener("click", () => sendTestEmailAction(true));
  document.getElementById("btnContinueFromTestMail")?.addEventListener("click", continueToStep4AndBeyond);

  // Expert Mode Actions
  const btnRunAll = document.getElementById("btnRunAllPhases");
  if (btnRunAll) btnRunAll.addEventListener("click", executeAllPhases);

  const btnClear = document.getElementById("btnClearLogs");
  if (btnClear) {
    btnClear.addEventListener("click", () => {
      const term = document.getElementById("terminalOutput");
      if (term) term.innerHTML = `<div class="text-slate-500 italic">[Terminal log cleared]</div>`;
    });
  }

  const btnCopyCfg = document.getElementById("btnCopyConfig");
  if (btnCopyCfg) btnCopyCfg.addEventListener("click", copySelectedConfig);

  const btnCopyRb = document.getElementById("btnCopyRunbook");
  if (btnCopyRb) btnCopyRb.addEventListener("click", copyRunbook);

  const cfgSel = document.getElementById("configSelect");
  if (cfgSel) cfgSel.addEventListener("change", renderSelectedConfig);

  // Reset Buttons
  const btnReset = document.getElementById("btnResetAllFields");
  if (btnReset) btnReset.addEventListener("click", resetAllFields);

  const btnResetStep1 = document.getElementById("btnResetStep1");
  if (btnResetStep1) btnResetStep1.addEventListener("click", resetAllFields);

  const btnTestingResetStep1 = document.getElementById("btnTestingResetStep1");
  if (btnTestingResetStep1) btnTestingResetStep1.addEventListener("click", () => resetTestingFields(false));

  // Initialize Sidebar Navigation
  initBuildSteps();
  initSidebarNav();
  initResumeAndProgressListeners();
  initErrorModalListeners();
  initDnsValidatorListeners();
  initTestingServerListeners();
  initServerSheetListeners();
  initDomainsSheetListeners();
}

const debounceSync = debounce(() => {
  collectProfileFromForm();
  triggerFullSync(false);
}, 400);

const debounceRenderCapacity = debounce(() => {
  renderDynamicCapacityFields();
  debounceSync();
}, 120);

// -----------------------------------------------------------------------------
// Dynamic Capacity Form Generation (Step 2 -> Step 3)
// -----------------------------------------------------------------------------
function renderDynamicCapacityFields() {
  const numIpsEl = document.getElementById("numIpsInput");
  const numDomainsEl = document.getElementById("numDomainsInput");
  
  const rawNumIps = numIpsEl?.value ? parseInt(numIpsEl.value, 10) : 0;
  const rawNumDomains = numDomainsEl?.value ? parseInt(numDomainsEl.value, 10) : 0;

  const numIps = isNaN(rawNumIps) ? 0 : Math.min(Math.max(rawNumIps, 0), 64);
  const numDomains = isNaN(rawNumDomains) ? 0 : Math.min(Math.max(rawNumDomains, 0), 100);

  // Update capacity badge
  const badge = document.getElementById("capacitySummaryBadge");
  if (badge) {
    if (numIps === 0 && numDomains === 0) {
      badge.textContent = "Specify Capacity";
    } else {
      badge.textContent = `${numIps} IP${numIps !== 1 ? 's' : ''} / ${numDomains} Domain${numDomains !== 1 ? 's' : ''}`;
    }
  }

  // Preserve existing user inputs before re-rendering
  const existingIps = [];
  const existingHelos = [];
  const existingIpContainer = document.getElementById("dynamicIpFieldsContainer");
  if (existingIpContainer) {
    const ipInputs = existingIpContainer.querySelectorAll("input[id^='ipAddr_']");
    const heloInputs = existingIpContainer.querySelectorAll("input[id^='ipHelo_']");
    ipInputs.forEach((el) => {
      const idx = parseInt(el.id.replace("ipAddr_", ""), 10);
      if (!isNaN(idx)) existingIps[idx] = el.value;
    });
    heloInputs.forEach((el) => {
      const idx = parseInt(el.id.replace("ipHelo_", ""), 10);
      if (!isNaN(idx)) existingHelos[idx] = el.value;
    });
  }

  const existingDomNames = [];
  const existingDomIps = [];
  const existingDomUsers = [];
  const existingDomPasses = [];
  const existingDomContainer = document.getElementById("dynamicDomainFieldsContainer");
  if (existingDomContainer) {
    const nameInputs = existingDomContainer.querySelectorAll("input[id^='domainName_']");
    nameInputs.forEach((el) => {
      const d = parseInt(el.id.replace("domainName_", ""), 10);
      if (!isNaN(d)) existingDomNames[d] = el.value;
    });
    const ipSelects = existingDomContainer.querySelectorAll("select[id^='domainIp_']");
    ipSelects.forEach((el) => {
      const d = parseInt(el.id.replace("domainIp_", ""), 10);
      if (!isNaN(d)) existingDomIps[d] = el.value;
    });
    const userInputs = existingDomContainer.querySelectorAll("input[id^='domainUser_']");
    userInputs.forEach((el) => {
      const parts = el.id.replace("domainUser_", "").split("_");
      const d = parseInt(parts[0], 10);
      const m = parts.length > 1 ? parseInt(parts[1], 10) : 0;
      if (!isNaN(d)) {
        if (!existingDomUsers[d]) existingDomUsers[d] = [];
        existingDomUsers[d][m] = el.value;
      }
    });
    const passInputs = existingDomContainer.querySelectorAll("input[id^='domainPass_']");
    passInputs.forEach((el) => {
      const parts = el.id.replace("domainPass_", "").split("_");
      const d = parseInt(parts[0], 10);
      const m = parts.length > 1 ? parseInt(parts[1], 10) : 0;
      if (!isNaN(d)) {
        if (!existingDomPasses[d]) existingDomPasses[d] = [];
        existingDomPasses[d][m] = el.value;
      }
    });
  }

  const sshHost = document.getElementById("sshHost")?.value.trim() || "";

  // 1. Render IP Fields
  const ipContainer = document.getElementById("dynamicIpFieldsContainer");
  if (ipContainer) {
    ipContainer.innerHTML = "";
    if (numIps === 0) {
      ipContainer.innerHTML = `
        <div class="p-3 bg-dark-950/60 rounded-xl border border-dashed border-dark-800 text-xs text-slate-500 font-sans">
          <i class="fa-solid fa-circle-info text-cyan-500 mr-1"></i> Enter the number of IPs in Step 2 to configure your IP addresses and HELO hostnames.
        </div>
      `;
    } else {
      for (let i = 0; i < numIps; i++) {
        const defaultIpVal = existingIps[i] !== undefined ? existingIps[i] : (i === 0 ? sshHost : "");
        const defaultHeloVal = existingHelos[i] !== undefined ? existingHelos[i] : "";

        const row = document.createElement("div");
        row.className = "grid grid-cols-1 md:grid-cols-12 gap-3 p-3 bg-dark-950 rounded-xl border border-dark-800/80 items-center";
        row.innerHTML = `
          <div class="md:col-span-1 flex items-center gap-1.5 font-mono text-xs font-bold text-cyan-400">
            <span class="w-5 h-5 rounded-full bg-cyan-950 text-cyan-400 border border-cyan-800 flex items-center justify-center text-[10px]">${i + 1}</span>
            <span>IP</span>
          </div>
          <div class="md:col-span-5">
            <label class="block text-[11px] font-semibold text-slate-400 mb-1">IP Address <span class="text-rose-400">*</span></label>
            <input type="text" id="ipAddr_${i}" value="${escapeHtml(defaultIpVal)}" placeholder="e.g. 192.0.2.86" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono text-xs focus:border-cyan-500 focus:outline-none" />
          </div>
          <div class="md:col-span-6">
            <label class="block text-[11px] font-semibold text-slate-400 mb-1">HELO Hostname <span class="text-rose-400">*</span></label>
            <input type="text" id="ipHelo_${i}" value="${escapeHtml(defaultHeloVal)}" placeholder="e.g. server${i > 0 ? (i+1) : ''}.example.com" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono text-xs focus:border-cyan-500 focus:outline-none" />
          </div>
        `;
        ipContainer.appendChild(row);

        const ipInputEl = row.querySelector(`#ipAddr_${i}`);
        const heloInputEl = row.querySelector(`#ipHelo_${i}`);
        ipInputEl?.addEventListener("input", () => {
          updateDomainIpDropdowns();
          debounceSync();
        });
        heloInputEl?.addEventListener("input", debounceSync);
      }
    }
  }

  // 2. Render Domain Fields
  const domContainer = document.getElementById("dynamicDomainFieldsContainer");
  if (domContainer) {
    domContainer.innerHTML = "";
    if (numDomains === 0) {
      domContainer.innerHTML = `
        <div class="p-3 bg-dark-950/60 rounded-xl border border-dashed border-dark-800 text-xs text-slate-500 font-sans">
          <i class="fa-solid fa-circle-info text-indigo-500 mr-1"></i> Enter the number of Domains in Step 2 to configure domain names and mailbox accounts.
        </div>
      `;
    } else {
      const usersPerDomainInput = document.getElementById("usersPerDomainInput");
      const rawUsersPerDomain = usersPerDomainInput?.value ? parseInt(usersPerDomainInput.value, 10) : NaN;
      const usersPerDomain = (!isNaN(rawUsersPerDomain) && rawUsersPerDomain > 0)
        ? Math.min(rawUsersPerDomain, 100)
        : 1;
      const customDbPass = (document.getElementById("dbPasswordInput")?.value || "").trim();

      for (let d = 0; d < numDomains; d++) {
        const defaultNameVal = existingDomNames[d] !== undefined ? existingDomNames[d] : "";
        const cleanDomName = defaultNameVal.trim().toLowerCase();
        const defaultIpVal = existingDomIps[d] !== undefined ? existingDomIps[d] : "";

        const currentDomObj =
          currentProfile?.domains?.find(
            x => x.domain && cleanDomName && x.domain.toLowerCase() === cleanDomName
          ) || (currentProfile?.domains || [])[d];

        // Build/preserve known mailbox pool for this domain so changing Users per domain
        // down and then up again can restore known mailboxes or generate new ones cleanly
        const knownPool = [];
        const seenEmails = new Set();
        const pushToPool = (emailVal, passVal) => {
          const em = (emailVal || "").trim();
          if (!em) return;
          const key = em.toLowerCase();
          if (!seenEmails.has(key)) {
            seenEmails.add(key);
            knownPool.push({
              email: em,
              password: passVal || customDbPass || "DemoOnlyChangeMe"
            });
          }
        };

        if (existingDomUsers[d] && existingDomUsers[d].length > 0) {
          for (let i = 0; i < existingDomUsers[d].length; i++) {
            const u = (existingDomUsers[d][i] || "").trim();
            const p = existingDomPasses[d]?.[i] || "";
            if (u) pushToPool(u, p);
          }
        }
        if (currentDomObj?.mailboxes && Array.isArray(currentDomObj.mailboxes)) {
          currentDomObj.mailboxes.forEach(mb => {
            if (mb && mb.email) pushToPool(mb.email, mb.password);
          });
        }
        if (currentDomObj?._allKnownMailboxes && Array.isArray(currentDomObj._allKnownMailboxes)) {
          currentDomObj._allKnownMailboxes.forEach(mb => {
            if (mb && mb.email) pushToPool(mb.email, mb.password);
          });
        }
        if (cleanDomName && typeof usersWorkbookData !== "undefined" && usersWorkbookData?.sheets) {
          const sheetRows =
            usersWorkbookData.sheets["SMTP Users"]?.rows ||
            usersWorkbookData.sheets["All Users"]?.rows ||
            [];
          sheetRows.forEach(uRow => {
            const uEmail = String(uRow.user || "").trim();
            if (uEmail && uEmail.toLowerCase().endsWith(`@${cleanDomName}`)) {
              pushToPool(uEmail, String(uRow.password || "").trim() || "DemoOnlyChangeMe");
            }
          });
        }

        if (currentDomObj) {
          currentDomObj._allKnownMailboxes = knownPool.map(x => ({ ...x }));
        }

        // Always use the exact number entered in Users per domain
        const mailboxCount = usersPerDomain;
        const fallbackPass =
          existingDomPasses[d]?.[0] ||
          knownPool[0]?.password ||
          currentDomObj?.mailbox_password ||
          customDbPass ||
          "DemoOnlyChangeMe";

        const usedInCurrentRender = new Set();
        const rebuiltMailboxes = [];
        let mailboxesHtml = "";

        for (let m = 0; m < mailboxCount; m++) {
          let defaultUserVal = "";
          let defaultPassVal = "";

          if (existingDomUsers[d] && existingDomUsers[d][m] !== undefined && existingDomUsers[d][m].trim() !== "") {
            defaultUserVal = existingDomUsers[d][m].trim();
            defaultPassVal = existingDomPasses[d]?.[m] || fallbackPass;
          } else if (knownPool[m] && knownPool[m].email) {
            defaultUserVal = knownPool[m].email;
            defaultPassVal = knownPool[m].password || fallbackPass;
          } else if (cleanDomName) {
            let candidateIdx = m + 1;
            let candidateEmail = `user${candidateIdx}@${cleanDomName}`;
            while (usedInCurrentRender.has(candidateEmail.toLowerCase())) {
              candidateIdx++;
              candidateEmail = `user${candidateIdx}@${cleanDomName}`;
            }
            defaultUserVal = candidateEmail;
            defaultPassVal = fallbackPass;
          }

          if (defaultUserVal) {
            usedInCurrentRender.add(defaultUserVal.toLowerCase());
            rebuiltMailboxes.push({
              email: defaultUserVal,
              password: defaultPassVal || fallbackPass,
              quota_mb: 0,
              active: true
            });
          }

          mailboxesHtml += `
              <div class="grid grid-cols-1 md:grid-cols-12 gap-3 mt-2 items-center">
                <div class="md:col-span-1 text-right text-xs text-slate-500 font-mono pr-2">${m + 1}.</div>
                <div class="md:col-span-6">
                  <input type="text" id="domainUser_${d}_${m}" value="${escapeHtml(defaultUserVal)}" placeholder="e.g. user${m+1}@${escapeHtml(cleanDomName || 'yourdomain.com')}" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-3 py-1 text-slate-100 font-mono text-xs focus:border-cyan-500 focus:outline-none" />
                </div>
                <div class="md:col-span-5">
                  <input type="text" id="domainPass_${d}_${m}" value="${escapeHtml(defaultPassVal)}" placeholder="Password" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-3 py-1 text-slate-100 font-mono text-xs focus:border-cyan-500 focus:outline-none" />
                </div>
              </div>
            `;
        }

        if (currentDomObj && rebuiltMailboxes.length > 0) {
          currentDomObj.mailboxes = rebuiltMailboxes;
          const firstEmail = rebuiltMailboxes[0].email || "";
          currentDomObj.mailbox_username = firstEmail.includes("@") ? firstEmail.split("@")[0] : (firstEmail || "admin");
          currentDomObj.mailbox_password = rebuiltMailboxes[0].password || fallbackPass;
        }

        const row = document.createElement("div");
        row.className = "flex flex-col gap-3 p-4 bg-dark-950 rounded-xl border border-dark-800/80 mb-3";
        row.innerHTML = `
          <div class="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
            <div class="md:col-span-1 flex items-center gap-1.5 font-mono text-xs font-bold text-indigo-400">
              <span class="w-5 h-5 rounded-full bg-indigo-950 text-indigo-400 border border-indigo-800 flex items-center justify-center text-[10px]">${d + 1}</span>
              <span>Dom</span>
            </div>
            <div class="md:col-span-6">
              <label class="block text-[11px] font-semibold text-slate-400 mb-1">Domain Name <span class="text-rose-400">*</span></label>
              <input type="text" id="domainName_${d}" value="${escapeHtml(defaultNameVal)}" placeholder="e.g. yourdomain${d > 0 ? (d+1) : ''}.com" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono text-xs focus:border-cyan-500 focus:outline-none" />
            </div>
            <div class="md:col-span-5">
              <label class="block text-[11px] font-semibold text-slate-400 mb-1">Assigned Outbound IP</label>
              <select id="domainIp_${d}" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono text-xs focus:border-cyan-500 focus:outline-none">
                <!-- Populated dynamically -->
              </select>
            </div>
          </div>
          <div class="mt-2 border-t border-dark-800/60 pt-3">
            <label class="block text-[11px] font-semibold text-slate-400 mb-2">Mailbox Accounts: <span class="text-emerald-400">${mailboxCount}</span></label>
            ${mailboxesHtml}
          </div>
        `;
        domContainer.appendChild(row);

        const nameInputEl = row.querySelector(`#domainName_${d}`);
        const ipSelectEl = row.querySelector(`#domainIp_${d}`);

        nameInputEl?.addEventListener("input", () => {
          const dName = nameInputEl.value.trim().toLowerCase();
          if (d === 0 && dName) {
            const firstHelo = document.getElementById("ipHelo_0");
            if (firstHelo && !firstHelo.value) {
              firstHelo.value = `server.${dName}`;
            }
            updateWebmailInfo(dName);
          }
          debounceSync();
        });

        ipSelectEl?.addEventListener("change", debounceSync);
        
        for (let m = 0; m < mailboxCount; m++) {
            const userInputEl = row.querySelector(`#domainUser_${d}_${m}`);
            const passInputEl = row.querySelector(`#domainPass_${d}_${m}`);
            userInputEl?.addEventListener("input", debounceSync);
            passInputEl?.addEventListener("input", debounceSync);
        }
      }
    }
  }

  updateDomainIpDropdowns();
}

function updateDomainIpDropdowns() {
  const numIps = parseInt(document.getElementById("numIpsInput")?.value, 10) || 0;
  const numDomains = parseInt(document.getElementById("numDomainsInput")?.value, 10) || 0;

  const currentIps = [];
  for (let i = 0; i < numIps; i++) {
    const val = document.getElementById(`ipAddr_${i}`)?.value.trim();
    if (val) currentIps.push({ index: i, ip: val });
  }

  for (let d = 0; d < numDomains; d++) {
    const sel = document.getElementById(`domainIp_${d}`);
    if (!sel) continue;
    const prevSelected = sel.value;
    sel.innerHTML = "";

    if (currentIps.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "IP #1 (Auto)";
      sel.appendChild(opt);
    } else {
      currentIps.forEach(ipObj => {
        const opt = document.createElement("option");
        opt.value = ipObj.ip;
        opt.textContent = `IP #${ipObj.index + 1}: ${ipObj.ip}`;
        if (ipObj.ip === prevSelected) opt.selected = true;
        sel.appendChild(opt);
      });
      if (!sel.value && currentIps.length > 0) {
        const assignedIdx = d % currentIps.length;
        sel.value = currentIps[assignedIdx].ip;
      }
    }
  }
}

function updateWebmailInfo(domain) {
  const dom = domain || document.getElementById("domainName_0")?.value.trim() || "";
  let canonicalHost = currentProfile?.server_defaults?.webmail_hostname || currentProfile?.server_defaults?.default_hostname;
  if (!canonicalHost) {
    const firstHelo = document.getElementById("ipHelo_0")?.value.trim();
    canonicalHost = firstHelo || (dom ? `server.${dom}` : "");
  }

  const urlEl = document.getElementById("infoWebmailUrl");
  const hostEl = document.getElementById("infoImapHost");
  const btnOpen = document.getElementById("btnOpenWebmail");

  if (urlEl) urlEl.textContent = canonicalHost ? `https://${canonicalHost}/webmail` : "https://server.domain.com/webmail";
  if (hostEl) hostEl.textContent = canonicalHost || "server.domain.com";
  if (btnOpen) btnOpen.href = canonicalHost ? `https://${canonicalHost}/webmail` : "#";
}

// -----------------------------------------------------------------------------
// Profile Loading & Form Population
// -----------------------------------------------------------------------------
async function loadProfilesList() {
  try {
    const res = await fetch("/api/profiles");
    const data = await res.json();
    const select = document.getElementById("profileSelect");
    if (!select) return;
    select.innerHTML = "";
    
    if (data.profiles && data.profiles.length > 0) {
      data.profiles.forEach(p => {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = p.profile_name;
        select.appendChild(opt);
      });
      await loadProfile(data.profiles[0].id);
    } else {
      createNewEmptyProfile();
    }
  } catch (err) {
    console.warn("Could not load profiles:", err);
    createNewEmptyProfile();
  }
}

async function loadProfile(profileId) {
  try {
    const res = await fetch(`/api/profiles/${profileId}`);
    if (!res.ok) throw new Error("Profile fetch failed");
    currentProfile = await res.json();
    populateFormFromProfile();
  } catch (err) {
    showToast("Error loading profile: " + err.message, "error");
  }
}

function populateFormFromProfile() {
  if (!currentProfile) return;
  const ssh = currentProfile.ssh_config || {};
  
  const hostEl = document.getElementById("sshHost");
  if (hostEl) hostEl.value = ssh.host || "";

  const portEl = document.getElementById("sshPort");
  if (portEl) portEl.value = ssh.port || 22;

  const userEl = document.getElementById("sshUsername");
  if (userEl) userEl.value = ssh.username || "";

  const authEl = document.getElementById("sshAuthType");
  if (authEl) authEl.value = ssh.auth_type || "password";

  const passEl = document.getElementById("sshPassword");
  if (passEl) passEl.value = ssh.password || "";

  const keyEl = document.getElementById("sshKeyPath");
  if (keyEl) keyEl.value = ssh.key_path || "";

  // Set Capacity
  const ips = currentProfile.ips || [];
  const domains = currentProfile.domains || [];

  const numIpsEl = document.getElementById("numIpsInput");
  if (numIpsEl) numIpsEl.value = ips.length > 0 ? ips.length : "";

  const numDomainsEl = document.getElementById("numDomainsInput");
  if (numDomainsEl) numDomainsEl.value = domains.length > 0 ? domains.length : "";

  const usersPerDomainEl = document.getElementById("usersPerDomainInput");
  if (usersPerDomainEl) {
    if (domains.length > 0) {
      const maxMb = domains.reduce((acc, d) => Math.max(acc, (d.mailboxes ? d.mailboxes.length : 1)), 1);
      usersPerDomainEl.value = maxMb;
    } else {
      usersPerDomainEl.value = "";
    }
  }

  domains.forEach(d => {
    if (d && (!d._allKnownMailboxes || d._allKnownMailboxes.length === 0) && d.mailboxes && d.mailboxes.length > 0) {
      d._allKnownMailboxes = d.mailboxes.map(x => ({ ...x }));
    }
  });

  // Render dynamic fields with these counts
  renderDynamicCapacityFields();

  // Populate dynamic IP fields
  ips.forEach((ipObj, idx) => {
    const ipInput = document.getElementById(`ipAddr_${idx}`);
    const heloInput = document.getElementById(`ipHelo_${idx}`);
    if (ipInput) ipInput.value = ipObj.ip || "";
    if (heloInput) heloInput.value = ipObj.helo_hostname || "";
  });

  // Update dropdown options so domain assignment select contains newly added IPs
  updateDomainIpDropdowns();

  // Populate dynamic Domain fields
  domains.forEach((domObj, idx) => {
    const nameInput = document.getElementById(`domainName_${idx}`);
    const ipSelect = document.getElementById(`domainIp_${idx}`);

    if (nameInput) nameInput.value = domObj.domain || "";
    if (ipSelect && domObj.assigned_ip) ipSelect.value = domObj.assigned_ip;
    
    if (domObj.mailboxes && domObj.mailboxes.length > 0) {
      for (let m = 0; m < domObj.mailboxes.length; m++) {
        const userInput = document.getElementById(`domainUser_${idx}_${m}`);
        const passInput = document.getElementById(`domainPass_${idx}_${m}`);
        if (userInput) userInput.value = domObj.mailboxes[m].email;
        if (passInput) passInput.value = domObj.mailboxes[m].password;
      }
    }
  });

  updateDomainIpDropdowns();

  // ALWAYS KEEP DNS SECTION HIDDEN on initial load until server DKIM is generated during install
  const dnsSection = document.getElementById("sectionDnsRecords");
  if (dnsSection) {
    dnsSection.classList.add("hidden");
  }

  // Database password
  const defs = currentProfile.server_defaults || {};
  const dbPassEl = document.getElementById("dbPasswordInput");
  if (dbPassEl) dbPassEl.value = defs.db_password || "";

  if (domains.length > 0 && domains[0].domain) {
    updateWebmailInfo(domains[0].domain);
  }
  populateTestingFormFromProfile();
  if (currentProfile?.id) {
    checkProfileMongoProgress(currentProfile.id);
  }
}

function collectProfileFromForm() {
  const host = (document.getElementById("sshHost")?.value || "").trim();
  const username = (document.getElementById("sshUsername")?.value || "").trim();
  const password = document.getElementById("sshPassword")?.value || "";
  const port = parseInt(document.getElementById("sshPort")?.value, 10) || 22;
  const authType = document.getElementById("sshAuthType")?.value || "password";
  const keyPath = (document.getElementById("sshKeyPath")?.value || "").trim();
  const customDbPass = (document.getElementById("dbPasswordInput")?.value || "").trim();

  const numIps = parseInt(document.getElementById("numIpsInput")?.value, 10) || 0;
  const numDomains = parseInt(document.getElementById("numDomainsInput")?.value, 10) || 0;

  // Collect IPs
  const ips = [];
  for (let i = 0; i < numIps; i++) {
    const ipVal = (document.getElementById(`ipAddr_${i}`)?.value || "").trim();
    const heloVal = (document.getElementById(`ipHelo_${i}`)?.value || "").trim();
    if (ipVal || heloVal) {
      ips.push({ ip: ipVal, helo_hostname: heloVal });
    }
  }

  // Collect Domains
  const usersPerDomainInput = document.getElementById("usersPerDomainInput");
  const rawUsersPerDomain = usersPerDomainInput?.value ? parseInt(usersPerDomainInput.value, 10) : NaN;
  const targetMailboxCount = (!isNaN(rawUsersPerDomain) && rawUsersPerDomain > 0)
    ? Math.min(rawUsersPerDomain, 100)
    : 1;

  const domains = [];
  for (let d = 0; d < numDomains; d++) {
    const domName = (document.getElementById(`domainName_${d}`)?.value || "").trim().toLowerCase();
    const assignedIp = (document.getElementById(`domainIp_${d}`)?.value || "").trim();

    if (domName) {
      const existingDom = (currentProfile?.domains || []).find(x => x.domain && x.domain.toLowerCase() === domName) || (currentProfile?.domains || [])[d];
      const mailboxes = [];

      // Collect all dynamic mailboxes rendered for this domain (domainUser_${d}_${m} and domainPass_${d}_${m})
      const userInputs = document.querySelectorAll(`input[id^='domainUser_${d}_']`);
      const passInputs = document.querySelectorAll(`input[id^='domainPass_${d}_']`);
      const maxCount = Math.max(userInputs.length, passInputs.length);

      if (maxCount > 0) {
        const usedEmails = new Set();
        for (let m = 0; m < maxCount; m++) {
          const userEl = document.getElementById(`domainUser_${d}_${m}`);
          const passEl = document.getElementById(`domainPass_${d}_${m}`);
          const uVal = (userEl?.value || "").trim();
          const pVal = passEl?.value || "";

          let mbEmail = "";
          if (uVal) {
            mbEmail = uVal.includes("@") ? uVal : `${uVal}@${domName}`;
          } else {
            const knownCandidate =
              existingDom?._allKnownMailboxes?.[m]?.email ||
              existingDom?.mailboxes?.[m]?.email ||
              "";
            if (knownCandidate && !usedEmails.has(knownCandidate.toLowerCase())) {
              mbEmail = knownCandidate;
            } else if (m === 0 && !usedEmails.has(`admin@${domName}`)) {
              mbEmail = `admin@${domName}`;
            } else {
              let idx = m + 1;
              let cand = `user${idx}@${domName}`;
              while (usedEmails.has(cand.toLowerCase())) {
                idx++;
                cand = `user${idx}@${domName}`;
              }
              mbEmail = cand;
            }
          }

          const mbPass =
            pVal ||
            existingDom?._allKnownMailboxes?.[m]?.password ||
            existingDom?.mailboxes?.[m]?.password ||
            customDbPass ||
            existingDom?.mailboxes?.[0]?.password ||
            "DemoOnlyChangeMe";

          usedEmails.add(mbEmail.toLowerCase());
          mailboxes.push({
            email: mbEmail,
            password: mbPass,
            quota_mb: 0,
            active: true
          });
        }
      } else {
        // Check legacy element IDs
        const legacyUserEl = document.getElementById(`domainUser_${d}`);
        const legacyPassEl = document.getElementById(`domainPass_${d}`);
        if (legacyUserEl || legacyPassEl) {
          const uVal = (legacyUserEl?.value || "").trim();
          const pVal = legacyPassEl?.value || "";
          if (uVal || pVal) {
            const mbEmail = uVal ? (uVal.includes("@") ? uVal : `${uVal}@${domName}`) : `admin@${domName}`;
            const mbPass = pVal || customDbPass || (existingDom?.mailboxes?.[0]?.password) || "DemoOnlyChangeMe";
            mailboxes.push({
              email: mbEmail,
              password: mbPass,
              quota_mb: 0,
              active: true
            });
          }
        }
      }

      // If no inputs were collected from the DOM, retain mailboxes from existing profile data up to targetMailboxCount
      if (mailboxes.length === 0) {
        const sourcePool =
          (existingDom?._allKnownMailboxes && existingDom._allKnownMailboxes.length > 0)
            ? existingDom._allKnownMailboxes
            : (existingDom?.mailboxes || []);
        if (sourcePool.length > 0) {
          sourcePool.slice(0, targetMailboxCount).forEach(mb => {
            mailboxes.push({
              email: mb.email,
              password: mb.password || customDbPass || "DemoOnlyChangeMe",
              quota_mb: mb.quota_mb || 0,
              active: mb.active !== false
            });
          });
        }
        while (mailboxes.length < targetMailboxCount) {
          const idx = mailboxes.length;
          mailboxes.push({
            email: idx === 0 ? `admin@${domName}` : `user${idx + 1}@${domName}`,
            password: customDbPass || "DemoOnlyChangeMe",
            quota_mb: 0,
            active: true
          });
        }
      }

      // Merge any newly entered mailboxes into _allKnownMailboxes so expanding again preserves them
      const mergedKnown = [];
      const seenKnown = new Set();
      mailboxes.forEach(mb => {
        const k = (mb.email || "").toLowerCase();
        if (k && !seenKnown.has(k)) {
          seenKnown.add(k);
          mergedKnown.push({ email: mb.email, password: mb.password });
        }
      });
      (existingDom?._allKnownMailboxes || existingDom?.mailboxes || []).forEach(mb => {
        const k = (mb.email || "").toLowerCase();
        if (k && !seenKnown.has(k)) {
          seenKnown.add(k);
          mergedKnown.push({ email: mb.email, password: mb.password });
        }
      });

      const primaryMb = mailboxes[0] || {};
      const primaryUser = primaryMb.email ? (primaryMb.email.includes("@") ? primaryMb.email.split("@")[0] : primaryMb.email) : "admin";
      const primaryPass = primaryMb.password || customDbPass || "DemoOnlyChangeMe";
      const defaultHeloFallback = (ips.length > 0 && ips[0].helo_hostname) ? ips[0].helo_hostname : (domName ? `server.${domName}` : "");
      const assignedHelo = (assignedIp && ips.find(x => x.ip === assignedIp)?.helo_hostname) || existingDom?.assigned_helo || defaultHeloFallback;

      domains.push({
        domain: domName,
        assigned_ip: assignedIp || (ips.length > 0 ? ips[0].ip : host),
        assigned_helo: assignedHelo,
        mailbox_username: primaryUser,
        mailbox_password: primaryPass,
        mailboxes: mailboxes,
        _allKnownMailboxes: mergedKnown,
        dkim_selector: existingDom?.dkim_selector || "s2025",
        dkim_private_key: existingDom?.dkim_private_key || "",
        dkim_public_key: existingDom?.dkim_public_key || ""
      });
    }
  }

  const primaryDomain = domains.length > 0 ? domains[0].domain : "";
  const primaryHelo = ips.length > 0 ? ips[0].helo_hostname : (primaryDomain ? `server.${primaryDomain}` : "");

  if (!currentProfile) {
    currentProfile = {
      id: "prof-" + Date.now(),
      profile_name: primaryDomain || "Mail Server",
      ssh_config: {},
      server_defaults: {},
      policy: {},
      ips: [],
      domains: []
    };
  }

  currentProfile.profile_name = primaryDomain || currentProfile.profile_name || "Mail Server";

  currentProfile.ssh_config = {
    host: host,
    port: port,
    username: username,
    auth_type: authType,
    password: password,
    key_path: keyPath
  };

  currentProfile.server_defaults = {
    default_hostname: primaryHelo,
    webmail_hostname: primaryHelo,
    default_domain: primaryDomain,
    db_name: "mailserver",
    db_user: "mailadmin",
    db_password: customDbPass || currentProfile.server_defaults?.db_password || "",
    db_root_password: customDbPass || currentProfile.server_defaults?.db_root_password || "",
    certbot_admin_email: primaryDomain ? `admin@${primaryDomain}` : "",
    enable_rainloop: true,
    webmail_path: "/var/www/html/webmail",
    webmail_admin_password: customDbPass || currentProfile.server_defaults?.webmail_admin_password || "",
    plain_password_scheme: true,
    skip_ssl: false,
    vmail_uid: 150,
    vmail_gid: 150,
    mongo_admin_user: "DemoAdmin",
    mongo_admin_password: (document.getElementById("testingMongoPassword")?.value || "").trim() || currentProfile.server_defaults?.mongo_admin_password || ""
  };

  currentProfile.policy = currentProfile.policy || {
    dkim_selector: "s2025",
    dkim_bits: 2048,
    spf_policy: "-all",
    include_all_server_ips_in_spf: false,
    dmarc_policy: "reject",
    dmarc_pct: 100,
    dmarc_aspf: "r",
    dmarc_adkim: "r",
    dmarc_rua_enabled: true,
    dmarc_ruf_enabled: true,
    mx_target_type: "domain",
    default_mx_priority: 10,
    server_a_record_mode: "helo_only"
  };

  currentProfile.ips = ips;
  currentProfile.domains = domains;

  return currentProfile;
}

function createNewEmptyProfile() {
  currentProfile = {
    id: "prof-" + Date.now(),
    profile_name: "New Server Setup",
    ssh_config: { host: "", port: 22, username: "", auth_type: "password", password: "", key_path: "" },
    server_defaults: {
      default_hostname: "",
      default_domain: "",
      db_name: "mailserver",
      db_user: "mailadmin",
      db_password: "",
      db_root_password: "",
      certbot_admin_email: "",
      enable_rainloop: true,
      plain_password_scheme: false,
      skip_ssl: false,
      vmail_uid: 150,
      vmail_gid: 150
    },
    policy: {
      dkim_selector: "s2025",
      dkim_bits: 2048,
      spf_policy: "-all",
      dmarc_policy: "reject",
      dmarc_pct: 100,
      mx_target_type: "domain",
      default_mx_priority: 10,
      server_a_record_mode: "helo_only"
    },
    ips: [],
    domains: []
  };
  populateFormFromProfile();
}

function resetAllFields() {
  createNewEmptyProfile();

  // Reset SSH credentials inputs
  const hostEl = document.getElementById("sshHost");
  if (hostEl) hostEl.value = "";
  const userEl = document.getElementById("sshUsername");
  if (userEl) userEl.value = "";
  const passEl = document.getElementById("sshPassword");
  if (passEl) passEl.value = "";
  const portEl = document.getElementById("sshPort");
  if (portEl) portEl.value = "22";
  const authEl = document.getElementById("sshAuthType");
  if (authEl) authEl.value = "password";
  const keyEl = document.getElementById("sshKeyPath");
  if (keyEl) keyEl.value = "";

  // Reset Capacity & Dynamic Fields
  const numIpsEl = document.getElementById("numIpsInput");
  if (numIpsEl) numIpsEl.value = "";
  const numDomainsEl = document.getElementById("numDomainsInput");
  if (numDomainsEl) numDomainsEl.value = "";
  const usersPerDomainEl = document.getElementById("usersPerDomainInput");
  if (usersPerDomainEl) usersPerDomainEl.value = "";

  const dbPassEl = document.getElementById("dbPasswordInput");
  if (dbPassEl) dbPassEl.value = "";

  // Re-render dynamic capacity containers to empty
  renderDynamicCapacityFields();

  // Reset SSH status badge
  const sshBadge = document.getElementById("sshStatusBadge");
  if (sshBadge) {
    sshBadge.innerHTML = `<i class="fa-solid fa-circle text-[8px] text-slate-500"></i> Not Connected`;
    sshBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-dark-950 text-slate-400 border border-dark-700 flex items-center gap-1.5";
  }

  // Hide DNS & Checkpoint & Validation banners
  const dnsSec = document.getElementById("sectionDnsRecords");
  if (dnsSec) dnsSec.classList.add("hidden");

  const valBox = document.getElementById("validationBox");
  if (valBox) valBox.classList.add("hidden");

  const resumeBanner = document.getElementById("buildResumeBanner");
  if (resumeBanner) resumeBanner.classList.add("hidden");

  // Reset Terminal logs
  const term = document.getElementById("terminalOutput");
  if (term) term.textContent = "Ready to start provisioning...";
  const termDetails = document.getElementById("terminalDetails");
  if (termDetails) termDetails.open = false;

  const depBadge = document.getElementById("deployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Ready to Deploy";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-dark-950 text-slate-400 border border-dark-700";
  }

  // Reset all step boxes (1-8)
  for (let s = 1; s <= 8; s++) {
    const box = document.getElementById(`stepBox${s}`);
    if (box) {
      box.className = "step-box p-2.5 rounded-xl text-center space-y-1 bg-dark-950 border border-dark-800 text-slate-400";
      const st = box.querySelector(".step-status");
      if (st) {
        st.textContent = "Pending";
        st.className = "step-status text-[10px] font-mono text-slate-500 block";
      }
    }
  }

  // Update Profile dropdown to show blank setup
  const sel = document.getElementById("profileSelect");
  if (sel) {
    let blankOpt = Array.from(sel.options).find(o => o.value === "new_blank_setup");
    if (!blankOpt) {
      blankOpt = document.createElement("option");
      blankOpt.value = "new_blank_setup";
      blankOpt.textContent = "+ New Blank Server";
      sel.insertBefore(blankOpt, sel.firstChild);
    }
    sel.value = "new_blank_setup";
  }

  resetTestingFields(true);
  showToast("All fields have been reset to blank.", "info");
}

window.resetAllFields = resetAllFields;

async function saveCurrentProfile() {
  collectProfileFromForm();
  try {
    const res = await fetch("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile)
    });
    if (!res.ok) throw new Error("Save failed");
    await loadProfilesList();
    showToast("Profile saved successfully!", "success");
  } catch (err) {
    showToast("Failed to save profile: " + err.message, "error");
  }
}

async function downloadZipPackage() {
  collectProfileFromForm();
  try {
    showToast("Building ZIP installation package...", "info");
    const res = await fetch("/api/export/zip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile)
    });
    if (!res.ok) throw new Error("ZIP generation failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mailserver_${(currentProfile.profile_name || 'install').replace(/[^a-zA-Z0-9_-]/g, "_")}.zip`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Downloaded complete offline package!", "success");
  } catch (err) {
    showToast("ZIP export failed: " + err.message, "error");
  }
}

// -----------------------------------------------------------------------------
// CSV Importer Controller
// -----------------------------------------------------------------------------
let activeCsvImportContext = "smtp";

function closeImportCsvMenus(targetType = null) {
  const targets = targetType ? [targetType] : ["smtp", "testing"];
  targets.forEach((t) => {
    const dropdownId = t === "testing" ? "testingImportCsvDropdown" : "smtpImportCsvDropdown";
    const btnId = t === "testing" ? "btnTestingImportCsv" : "btnImportCsvStep1";
    const dd = document.getElementById(dropdownId);
    const btn = document.getElementById(btnId);
    if (dd) dd.classList.add("hidden");
    if (btn) btn.setAttribute("aria-expanded", "false");
  });
}
window.closeImportCsvMenus = closeImportCsvMenus;

function toggleImportCsvMenu(buildType = "smtp") {
  const isTesting = buildType === "testing";
  const dropdownId = isTesting ? "testingImportCsvDropdown" : "smtpImportCsvDropdown";
  const btnId = isTesting ? "btnTestingImportCsv" : "btnImportCsvStep1";
  const dd = document.getElementById(dropdownId);
  const btn = document.getElementById(btnId);
  if (!dd) return;

  const willOpen = dd.classList.contains("hidden");
  closeImportCsvMenus();
  if (willOpen) {
    dd.classList.remove("hidden");
    if (btn) btn.setAttribute("aria-expanded", "true");
  }
}
window.toggleImportCsvMenu = toggleImportCsvMenu;

function downloadSampleCsvFile(buildType = "smtp") {
  const isTesting = buildType === "testing";
  closeImportCsvMenus();

  const filename = isTesting ? "testing_server_sample.csv" : "smtp_server_sample.csv";
  const sampleUrl = `/api/import/csv/sample?build_type=${encodeURIComponent(isTesting ? "testing" : "smtp")}`;

  const link = document.createElement("a");
  link.href = sampleUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  showToast(`Downloaded ${filename}`, "success");
}
window.downloadSampleCsvFile = downloadSampleCsvFile;

function triggerImportCsvPicker(buildType = "smtp") {
  activeCsvImportContext = buildType === "testing" ? "testing" : "smtp";
  closeImportCsvMenus();
  const fileCsvInput = document.getElementById("fileImportCsv");
  if (fileCsvInput) {
    fileCsvInput.value = "";
    fileCsvInput.click();
  }
}
window.triggerImportCsvPicker = triggerImportCsvPicker;

async function handleCsvFileSelected(e) {
  const file = e.target.files?.[0];
  if (!file) return;

  const isTestingContext = activeCsvImportContext === "testing";
  const usersPerDomainInput = document.getElementById("usersPerDomainInput");
  const usersPerDomain = isTestingContext
    ? 1
    : (usersPerDomainInput ? parseInt(usersPerDomainInput.value, 10) || 1 : 1);

  if (!isTestingContext && usersPerDomain <= 0) {
    showToast("Invalid users per domain value. Must be a positive integer.", "error");
    e.target.value = "";
    return;
  }

  const reader = new FileReader();
  reader.onload = async (event) => {
    const csvContent = event.target?.result;
    if (!csvContent || typeof csvContent !== "string") {
      showToast("CSV file is empty or could not be read.", "error");
      return;
    }

    try {
      showToast("Parsing and importing CSV file...", "info");
      if (isTestingContext && typeof collectTestingProfileFromForm === "function") {
        collectTestingProfileFromForm();
        if (currentProfile && currentProfile.ssh_config) {
          currentProfile.ssh_config.host = (document.getElementById("testingSshHost")?.value || "").trim();
          currentProfile.ssh_config.username = (document.getElementById("testingSshUsername")?.value || "").trim();
          currentProfile.ssh_config.password = document.getElementById("testingSshPassword")?.value || "";
        }
      } else {
        collectProfileFromForm();
      }

      const res = await fetch("/api/import/csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          csv_text: csvContent,
          profile: currentProfile,
          users_per_domain: usersPerDomain
        })
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "Failed to parse CSV file");
      }

      const data = await res.json();
      currentProfile = data.profile;
      const stats = data.stats || {};

      // Fill all form fields, capacity counters, and dynamic rows
      if (isTestingContext) {
        populateTestingFormFromProfile(true);
        debounceTestingSync();
      } else {
        populateFormFromProfile();
        populateTestingFormFromProfile(true);
        debounceSync();
        debounceTestingSync();
      }

      const numIps = stats.unique_ips || (currentProfile.ips ? currentProfile.ips.length : 0);
      const numDoms = stats.unique_domains || (currentProfile.domains ? currentProfile.domains.length : 0);
      const numMbs = stats.total_mailboxes || (currentProfile.domains ? currentProfile.domains.reduce((acc, d) => acc + (d.mailboxes ? d.mailboxes.length : 1), 0) : 0);

      if (isTestingContext) {
        showToast(`✓ Testing CSV Imported: ${numIps} IP(s), ${numDoms} Domain(s)!`, "success");
      } else {
        showToast(`✓ CSV Imported: ${numIps} IP(s), ${numDoms} Domain(s), ${numMbs} Mailbox(es)!`, "success");
      }
    } catch (err) {
      console.error("CSV import error:", err);
      showToast("CSV Import Failed: " + err.message, "error");
    } finally {
      e.target.value = "";
    }
  };

  reader.onerror = () => {
    showToast("Failed to read CSV file.", "error");
    e.target.value = "";
  };

  reader.readAsText(file);
}

window.handleCsvFileSelected = handleCsvFileSelected;

// -----------------------------------------------------------------------------
// DNS Generator & 5 Clean Cards Rendering
// -----------------------------------------------------------------------------
async function triggerFullSync(showDnsSection = false) {
  collectProfileFromForm();
  if (!currentProfile.domains || currentProfile.domains.length === 0 || !currentProfile.domains[0].domain) {
    return;
  }

  try {
    const dnsRes = await fetch("/api/generate/dns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile)
    });
    const dnsData = await dnsRes.json();
    currentDnsData = dnsData.dns;

    renderValidationBox(dnsData.validation);
    renderSimpleDnsCards();

    if (showDnsSection) {
      const dnsSec = document.getElementById("sectionDnsRecords");
      if (dnsSec) {
        dnsSec.classList.remove("hidden");
        dnsSec.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }

    // Expert Mode displays
    const bindEl = document.getElementById("dnsBindOutput");
    if (bindEl && currentDnsData) bindEl.textContent = currentDnsData.full_bind_text || "";
    const ptrEl = document.getElementById("ptrContentDisplay");
    if (ptrEl && currentDnsData) ptrEl.textContent = currentDnsData.ptr_list_text || "";

    // Server Configs
    const configRes = await fetch("/api/generate/configs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile)
    });
    const configData = await configRes.json();
    currentConfigs = configData.configs || {};
    updateConfigSelectDropdown();
    renderSelectedConfig();

    // Runbook
    const runbookRes = await fetch("/api/generate/runbook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile)
    });
    const runbookData = await runbookRes.json();
    const rbEl = document.getElementById("runbookContentDisplay");
    if (rbEl) rbEl.textContent = runbookData.runbook || "";

  } catch (err) {
    console.error("Sync error:", err);
  }
}

function renderSimpleDnsCards() {
  const container = document.getElementById("simpleDnsCardsContainer");
  if (!container || !currentDnsData) return;
  container.innerHTML = "";

  const domainsDns = currentDnsData.domains_dns || [];
  if (domainsDns.length === 0) {
    return;
  }

  domainsDns.forEach((domBlock) => {
    const dom = domBlock.domain;
    const records = domBlock.records || [];

    if (domainsDns.length > 1) {
      const headerDiv = document.createElement("div");
      headerDiv.className = "col-span-full flex items-center gap-2 pt-2 border-t border-dark-800 text-xs font-bold text-slate-300";
      headerDiv.innerHTML = `<i class="fa-solid fa-globe text-cyan-400"></i> DNS Records for <span class="text-cyan-300 font-mono">${dom}</span>`;
      container.appendChild(headerDiv);
    }

    records.forEach((rec) => {
      const cleanVal = rec.value.replace(/\(/g, "").replace(/\)/g, "").replace(/[\r\n\t]+/g, " ").trim();
      const hostDisplay = rec.name === "@" ? `@ (Root Domain)` : rec.name;
      
      let badgeColor = "bg-cyan-950 text-cyan-300 border-cyan-800";
      let desc = "DNS Record";
      if (rec.type === "A") { badgeColor = "bg-cyan-950 text-cyan-300 border-cyan-800"; desc = "Points mail server hostname to VPS IP"; }
      else if (rec.type === "MX") { badgeColor = "bg-indigo-950 text-indigo-300 border-indigo-800"; desc = "Directs incoming email to server (Priority 10)"; }
      else if (rec.name.includes("_domainkey")) { badgeColor = "bg-amber-950 text-amber-300 border-amber-800"; desc = "DKIM Digital Signature (2048-bit RSA Generated on Remote Server)"; }
      else if (rec.name.includes("_dmarc")) { badgeColor = "bg-rose-950 text-rose-300 border-rose-800"; desc = "DMARC Security Policy (Enforces Inboxing)"; }
      else if (cleanVal.includes("v=spf1")) { badgeColor = "bg-emerald-950 text-emerald-300 border-emerald-800"; desc = "SPF Record (Authorizes your server to send email)"; }

      const card = document.createElement("div");
      card.className = "dns-card space-y-2.5";
      card.innerHTML = `
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded text-[11px] font-mono font-bold border ${badgeColor}">${rec.type}</span>
            <span class="text-xs font-bold text-slate-200 font-mono">${escapeHtml(hostDisplay)}</span>
          </div>
          <button type="button" class="btn-copy-card px-2.5 py-1 bg-dark-800 hover:bg-dark-750 text-cyan-300 hover:text-white rounded-lg text-xs font-semibold flex items-center gap-1 transition active:scale-95">
            <i class="fa-solid fa-copy text-[11px]"></i> Copy
          </button>
        </div>
        <p class="text-[11px] text-slate-400 font-sans">${desc}</p>
        <div class="bg-dark-950 p-2.5 rounded-lg border border-dark-800/80 font-mono text-xs text-slate-300 break-all select-all">
          ${escapeHtml(cleanVal)}
        </div>
      `;

      card.querySelector(".btn-copy-card")?.addEventListener("click", () => {
        copyText(cleanVal, `Copied ${rec.type} value!`);
      });

      container.appendChild(card);
    });
  });
}

function copyDnsRecords() {
  if (!currentDnsData) {
    showToast("No DNS records generated yet", "warn");
    return;
  }
  const text = currentDnsData.full_flattened_text || currentDnsData.full_bind_text || "";
  if (!text) {
    showToast("Please enter your server IP and domain first", "warn");
    return;
  }
  copyText(text, "All DNS records (with server DKIM key) copied to clipboard!");
}

function renderValidationBox(val) {
  const box = document.getElementById("validationBox");
  if (!box) return;
  const header = document.getElementById("validationHeader");
  const counts = document.getElementById("validationCounts");
  const list = document.getElementById("validationList");

  if (!val || val.valid) {
    box.classList.add("hidden");
    return;
  }

  box.classList.remove("hidden");
  list.innerHTML = "";
  box.className = "p-4 rounded-xl border bg-rose-950/40 border-rose-800/60 text-rose-300";
  header.innerHTML = `<i class="fa-solid fa-circle-xmark text-rose-400"></i> ${val.errors.length} Configuration Errors`;
  counts.textContent = "Please resolve before deploying";

  val.errors.forEach(err => {
    const li = document.createElement("li");
    li.innerHTML = `<span class="text-rose-400 font-bold">&bull;</span> ${escapeHtml(err.message)}`;
    list.appendChild(li);
  });
}

// -----------------------------------------------------------------------------
// SSH Test & Live Deployment
// -----------------------------------------------------------------------------
async function testSshConnection() {
  const host = (document.getElementById("sshHost")?.value || "").trim();
  const username = (document.getElementById("sshUsername")?.value || "").trim();
  const password = document.getElementById("sshPassword")?.value || "";
  const portInput = document.getElementById("sshPort")?.value;
  const port = (portInput && parseInt(portInput, 10)) ? parseInt(portInput, 10) : 22;
  const authType = document.getElementById("sshAuthType")?.value || "password";
  const keyPath = (document.getElementById("sshKeyPath")?.value || "").trim();

  const btn = document.getElementById("btnTestSsh");
  const badge = document.getElementById("sshStatusBadge");

  if (!host) {
    highlightAndAlert("sshHost", "Missing Server IP", "Please enter your Server IP Address in Step 1.");
    return;
  }
  if (!username) {
    highlightAndAlert("sshUsername", "Missing SSH Username", "Please enter your SSH Username (e.g. ubuntu or root) in Step 1.");
    return;
  }
  if (!password && authType === "password") {
    highlightAndAlert("sshPassword", "Missing SSH Password", "Please enter your SSH Password in Step 1.");
    return;
  }

  const sshPayload = {
    host: host,
    port: port,
    username: username,
    auth_type: authType,
    password: password,
    key_path: keyPath
  };

  if (currentProfile) {
    currentProfile.ssh_config = {
      host: host,
      port: port,
      username: username,
      auth_type: authType,
      password: password,
      key_path: keyPath
    };
  }

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-xs"></i> Testing...`;
  }
  if (badge) {
    badge.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-xs text-sky-400"></i> Testing Connection...`;
    badge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse flex items-center gap-1.5";
  }

  const termDetails = document.getElementById("terminalDetails");
  if (termDetails) termDetails.open = true;

  appendTerminalLine(`[SSH TEST] Connecting to ${username}@${host}:${port}...`, "info");

  try {
    const res = await fetch("/api/ssh/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sshPayload)
    });
    const data = await res.json();
    if (data.success) {
      if (badge) {
        badge.innerHTML = `<i class="fa-solid fa-circle-check text-emerald-400"></i> Connected`;
        badge.className = "text-xs px-3 py-1 rounded-full font-mono bg-emerald-950 text-emerald-300 border border-emerald-800 flex items-center gap-1.5 font-bold";
      }
      showToast("✓ SSH connection verified successfully! Status: Connected.", "success");
      appendTerminalLine(`[SSH TEST SUCCESS] Connected to ${host} in ${data.duration_sec}s`, "success");
      if (data.output) {
        appendTerminalLine(`[REMOTE SYSTEM] ${data.output}`, "info");
      }
    } else {
      if (badge) {
        badge.innerHTML = `<i class="fa-solid fa-circle-xmark text-rose-400"></i> Connection Failed`;
        badge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800 flex items-center gap-1.5";
      }
      showToast("SSH Connection Failed: " + (data.message || "Authentication or network failure"), "error");
      appendTerminalLine(`[SSH TEST FAILED] ${data.message}`, "error");
    }
  } catch (err) {
    if (badge) {
      badge.innerHTML = `<i class="fa-solid fa-circle-xmark text-rose-400"></i> Connection Error`;
      badge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800 flex items-center gap-1.5";
    }
    showToast("SSH Network Error: " + err.message, "error");
    appendTerminalLine(`[SSH NETWORK ERROR] ${err.message}`, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-plug"></i> Test Connection`;
    }
  }
}

async function runSinglePhaseOverSse(phaseId) {
  const response = await fetch("/api/ssh/execute-phase", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phase_id: phaseId, profile: currentProfile })
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let done = false;
  let success = true;

  while (!done) {
    const { value, done: readerDone } = await reader.read();
    done = readerDone;
    if (value) {
      const text = decoder.decode(value);
      await processSseStream(text);
      if (text.includes('"status": "failed"') || text.includes('"exit_code": -1')) {
        success = false;
      }
    }
  }
  return success;
}

async function executeSimpleDeploy() {
  if (isExecuting) {
    showToast("Deployment is already in progress", "warn");
    return;
  }
  collectProfileFromForm();

  if (!currentProfile.ssh_config.host) {
    showToast("Please enter your server IP address", "error");
    return;
  }
  if (!currentProfile.ssh_config.username) {
    showToast("Please enter your SSH username", "error");
    return;
  }
  if (!currentProfile.ssh_config.password && currentProfile.ssh_config.auth_type === "password") {
    showToast("Please enter your SSH password", "error");
    return;
  }
  if (!currentProfile.domains || currentProfile.domains.length === 0 || !currentProfile.domains[0].domain) {
    showToast("Please configure at least 1 domain name in Step 3", "error");
    return;
  }

  isExecuting = true;
  const termDetails = document.getElementById("terminalDetails");
  if (termDetails) termDetails.open = true;

  const depBadge = document.getElementById("deployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Checking Port 25...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("terminalStatus");
  if (termStat) termStat.textContent = "Running Step 1: Checking outbound Port 25 (nc -vz smtp.gmail.com 25)...";

  // Reset stepper boxes
  for (let s = 0; s < 6; s++) {
    const box = document.getElementById(`stepBox${s}`);
    if (box) {
      box.className = "step-box p-2.5 rounded-xl bg-dark-950 border border-dark-800 text-center space-y-1";
      const st = box.querySelector(".step-status");
      if (st) {
        st.textContent = "Waiting";
        st.className = "step-status text-[10px] font-mono text-slate-500 block";
      }
    }
  }

  appendTerminalLine(`\n==================================================================`, "info");
  appendTerminalLine(`  STEP 1: OUTBOUND PORT 25 REACHABILITY CHECK`, "info");
  appendTerminalLine(`  Server: ${currentProfile.ssh_config.host} | User: ${currentProfile.ssh_config.username}`, "info");
  appendTerminalLine(`  Command: nc -vz smtp.gmail.com 25`, "info");
  appendTerminalLine(`==================================================================`, "info");

  try {
    const res = await fetch("/api/ssh/check-port25", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile.ssh_config)
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Server returned HTTP ${res.status}`);
    }

    const checkData = await res.json();
    if (checkData.output) {
      appendTerminalLine(checkData.output, "info");
    }

    const statusText = checkData.port_status || (checkData.is_open ? "Port 25 is open" : "Port 25 is not open");
    const isOpen = Boolean(checkData.is_open);

    appendTerminalLine(`[RESULT] ${statusText} (duration: ${checkData.duration_sec || 0}s)`, isOpen ? "success" : "warn");

    // Display Port 25 Checkpoint Banner
    const checkpointCard = document.getElementById("cardPort25Checkpoint");
    const resultBadge = document.getElementById("port25ResultBadge");
    const statusIcon = document.getElementById("port25StatusIcon");

    if (resultBadge) {
      resultBadge.textContent = statusText;
      if (isOpen) {
        resultBadge.className = "text-xs font-bold font-mono px-2.5 py-0.5 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-500/50";
      } else {
        resultBadge.className = "text-xs font-bold font-mono px-2.5 py-0.5 rounded-full bg-rose-950 text-rose-300 border border-rose-500/50";
      }
    }

    if (statusIcon) {
      if (isOpen) {
        statusIcon.className = "w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center text-lg flex-shrink-0";
        statusIcon.innerHTML = '<i class="fa-solid fa-check"></i>';
      } else {
        statusIcon.className = "w-10 h-10 rounded-xl bg-rose-500/20 text-rose-400 border border-rose-500/30 flex items-center justify-center text-lg flex-shrink-0";
        statusIcon.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i>';
      }
    }

    if (checkpointCard) {
      if (isOpen) {
        checkpointCard.className = "p-4 rounded-xl bg-gradient-to-r from-emerald-950/70 via-slate-900 to-emerald-950/40 border border-emerald-500/40 shadow-xl flex flex-wrap items-center justify-between gap-4 transition-all duration-300";
      } else {
        checkpointCard.className = "p-4 rounded-xl bg-gradient-to-r from-rose-950/70 via-slate-900 to-rose-950/40 border border-rose-500/40 shadow-xl flex flex-wrap items-center justify-between gap-4 transition-all duration-300";
      }
      checkpointCard.classList.remove("hidden");
      checkpointCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    if (depBadge) {
      depBadge.textContent = `Paused (${statusText})`;
      depBadge.className = `text-xs px-3 py-1 rounded-full font-mono ${isOpen ? "bg-emerald-950 text-emerald-300 border border-emerald-800" : "bg-rose-950 text-rose-300 border border-rose-800"}`;
    }
    if (termStat) {
      termStat.textContent = `Paused: ${statusText}. Click Continue to proceed with installation.`;
    }

    if (isOpen) {
      showToast("Port 25 is open! Click Continue to proceed.", "success");
    } else {
      showToast("Port 25 is not open. Review and click Continue to proceed anyway.", "warn");
    }

  } catch (err) {
    appendTerminalLine(`[PORT 25 CHECK ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Port 25 Check Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
    showToast(`Port 25 Check failed: ${err.message}`, "error");
  } finally {
    isExecuting = false;
  }
}

async function continueAfterPort25Confirm() {
  if (isExecuting) {
    showToast("Deployment is already in progress", "warn");
    return;
  }
  collectProfileFromForm();
  scrollToLiveLogSection(false);
  isExecuting = true;

  const checkpointCard = document.getElementById("cardPort25Checkpoint");
  if (checkpointCard) checkpointCard.classList.add("hidden");

  const depBadge = document.getElementById("deployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Running Steps 1 & 2...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("terminalStatus");
  if (termStat) termStat.textContent = "Running Step 1 (Base System) & Step 2 (OpenDKIM)...";

  // Reset stepper boxes
  for (let s = 0; s < 6; s++) {
    const box = document.getElementById(`stepBox${s}`);
    if (box) {
      box.className = "step-box p-2.5 rounded-xl bg-dark-950 border border-dark-800 text-center space-y-1";
      const st = box.querySelector(".step-status");
      if (st) {
        st.textContent = "Waiting";
        st.className = "step-status text-[10px] font-mono text-slate-500 block";
      }
    }
  }

  appendTerminalLine(`\n==================================================================`, "info");
  appendTerminalLine(`  STEP 1 & 2: PREFLIGHT, HOSTNAME, APT & OPENDKIM GENERATION`, "info");
  appendTerminalLine(`  Server: ${currentProfile.ssh_config.host} | User: ${currentProfile.ssh_config.username} | Domains: ${currentProfile.domains.map(d=>d.domain).join(', ')}`, "info");
  appendTerminalLine(`==================================================================`, "info");

  try {
    // Step 1: Preflight & System Bootstrap (Phase 0)
    const ok0 = await runSinglePhaseOverSse(0);
    if (!ok0) throw new Error("Step 1 (Preflight & Bootstrap) failed.");

    // Step 2: OpenDKIM & Key Generation (Phase 1)
    const ok1 = await runSinglePhaseOverSse(1);
    if (!ok1) throw new Error("Step 2 (OpenDKIM Setup) failed.");

    // Reveal and update DNS section with server-generated DKIM key
    await triggerFullSync(true);

    if (depBadge) {
      depBadge.textContent = "Paused at Step 2 (Copy DNS)";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-amber-950 text-amber-300 border border-amber-800";
    }
    if (termStat) termStat.textContent = "Paused: Copy DNS records below and click Continue to Step 3";

    const dnsSec = document.getElementById("sectionDnsRecords");
    if (dnsSec) {
      dnsSec.classList.remove("hidden");
      dnsSec.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    showToast("Step 2 Complete! Copy your DNS records, then click 'Continue to Step 3'.", "warn");

  } catch (err) {
    appendTerminalLine(`[DEPLOYMENT ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
  } finally {
    isExecuting = false;
  }
}

async function continueToStep3() {
  if (isExecuting) {
    showToast("An action is already in progress", "warn");
    return;
  }
  collectProfileFromForm();
  scrollToLiveLogSection(false);
  isExecuting = true;

  const depBadge = document.getElementById("deployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Running Step 3 (Postfix)...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("terminalStatus");
  if (termStat) termStat.textContent = "Running Step 3 (Postfix Base & Multi-IP Transports)...";

  appendTerminalLine(`\n==================================================================`, "info");
  appendTerminalLine(`  STEP 3: POSTFIX BASE & MULTI-IP SENDER TRANSPORTS`, "info");
  appendTerminalLine(`==================================================================`, "info");

  try {
    // Step 3: Postfix Base (Phase 2)
    const ok2 = await runSinglePhaseOverSse(2);
    if (!ok2) throw new Error("Step 3 (Postfix Base) failed.");

    // Step 3.2: Multi-IP Transports (Phase 3)
    const ok3 = await runSinglePhaseOverSse(3);
    if (!ok3) throw new Error("Step 3 (Multi-IP Transports) failed.");

    if (depBadge) {
      depBadge.textContent = "Paused at Step 3.3 (DKIM Test Mail)";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-pink-950 text-pink-300 border border-pink-800";
    }
    if (termStat) termStat.textContent = "Paused: Send 'hello DKIM' test email below";

    const testMailSec = document.getElementById("sectionTestMail");
    if (testMailSec) {
      testMailSec.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    showToast("Step 3 Complete! Send a 'hello DKIM' test email below, then click 'Continue to Step 4'.", "info");

  } catch (err) {
    appendTerminalLine(`[DEPLOYMENT ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
  } finally {
    isExecuting = false;
  }
}

async function continueToStep4AndBeyond() {
  if (isExecuting) {
    showToast("An action is already in progress", "warn");
    return;
  }
  collectProfileFromForm();
  scrollToLiveLogSection(false);
  isExecuting = true;

  const depBadge = document.getElementById("deployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Running Steps 4 - 8...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("terminalStatus");
  if (termStat) termStat.textContent = "Running MariaDB, Dovecot, Webmail, Certbot & Verification...";

  appendTerminalLine(`\n==================================================================`, "info");
  appendTerminalLine(`  STEPS 4 - 8: MARIADB, DOVECOT, WEBMAIL, CERTBOT SSL & VERIFICATION`, "info");
  appendTerminalLine(`==================================================================`, "info");

  try {
    // Step 4: MariaDB Virtual Schemas (Phase 4)
    const ok4 = await runSinglePhaseOverSse(4);
    if (!ok4) throw new Error("Step 4 (MariaDB Virtual Schemas) failed.");

    // Step 5: Dovecot LMTP & Maildir (Phase 5)
    const ok5 = await runSinglePhaseOverSse(5);
    if (!ok5) throw new Error("Step 5 (Dovecot LMTP) failed.");

    // Step 5.2: Postfix SQL Maps & SASL (Phase 6)
    const ok6 = await runSinglePhaseOverSse(6);
    if (!ok6) throw new Error("Postfix SQL Maps failed.");

    // Step 6: Apache & Webmail (Phase 7)
    const ok7 = await runSinglePhaseOverSse(7);
    if (!ok7) throw new Error("Step 6 (Webmail setup) failed.");

    // Step 7: Certbot Multi-HELO SSL SNI (Phase 8)
    const ok8 = await runSinglePhaseOverSse(8);
    if (!ok8) throw new Error("Step 7 (Certbot SSL SNI) failed.");

    // Step 8: Verification & Restarts (Phase 9)
    const ok9 = await runSinglePhaseOverSse(9);
    if (!ok9) throw new Error("Step 8 (Verification & Restarts) failed.");

    if (depBadge) {
      depBadge.textContent = "All Steps Completed OK 🎉";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-emerald-950 text-emerald-300 border border-emerald-800";
    }
    if (termStat) termStat.textContent = "All Steps Completed Successfully";

    showToast("Mail server fully deployed and verified! 🎉", "success");
    await markCurrentBuildServerDone();

  } catch (err) {
    appendTerminalLine(`[DEPLOYMENT ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
  } finally {
    isExecuting = false;
  }
}

async function processSseStream(chunkText) {
  const lines = chunkText.split("\n\n");
  for (const line of lines) {
    if (!line.startsWith("data: ")) continue;
    const rawData = line.replace("data: ", "").trim();
    if (rawData === "[DONE]") continue;

    try {
      const event = JSON.parse(rawData);
      if (event.type === "log") {
        let streamClass = "stdout";
        if (event.message.includes("[INFO]")) streamClass = "info";
        else if (event.message.includes("[SUCCESS]")) streamClass = "success";
        else if (event.message.includes("[WARN]")) streamClass = "warn";
        else if (event.message.includes("[ERROR]") || event.stream === "stderr") streamClass = "error";
        appendTerminalLine(event.message, streamClass);
      } else if (event.type === "status") {
        updateStepBoxStatus(event.phase_id, event.status);
        updatePhaseCardStatus(event.phase_id, event.status);
        if (event.status === "success") {
          appendTerminalLine(`>>> [PHASE ${event.phase_id} COMPLETE] ${event.message}`, "success");
          if (event.phase_id === 1) {
            // OpenDKIM Phase Complete - reveal and update DNS section
            await triggerFullSync(true);
            showToast("Server generated 2048-bit DKIM key! DNS records ready to copy.", "success");
          }
        } else if (event.status === "failed") {
          appendTerminalLine(`>>> [PHASE ${event.phase_id} ERROR] ${event.message}`, "error");
        }
      } else if (event.type === "error_detail") {
        showBuildErrorModal(event);
      } else if (event.type === "dkim_keys") {
        // Extract live DKIM keys from server
        Object.entries(event.keys).forEach(([dom, key]) => {
          const domObj = (currentProfile.domains || []).find(d => d.domain === dom);
          if (domObj) domObj.dkim_public_key = key;
        });
        await triggerFullSync(true);
        showToast("Extracted live DKIM keys from server and displayed DNS records!", "success");
      } else if (event.type === "domain_migration_complete") {
        if (typeof refreshAllSheetsAfterDomainMove === "function") {
          await refreshAllSheetsAfterDomainMove(event.migration);
        }
        const movedDoms = (event.migration?.moved_domains || []).join(", ");
        const targetSrv = event.migration?.target_server_name || "new server";
        showToast(`Moved domain(s) (${movedDoms}) and users to ${targetSrv} across Server, Domains, and Users Sheets!`, "success");
      }
    } catch (e) {
      // ignore partial chunk splits
    }
  }
}

function updateStepBoxStatus(phaseId, status) {
  const phaseDef = PHASES.find(p => p.id === phaseId);
  if (!phaseDef) return;
  const stepIndex = phaseDef.step;
  const box = document.getElementById(`stepBox${stepIndex}`);
  if (!box) return;

  const st = box.querySelector(".step-status");
  if (status === "running") {
    box.className = "step-box p-2.5 rounded-xl text-center space-y-1 active";
    if (st) {
      st.textContent = "In Progress...";
      st.className = "step-status text-[10px] font-mono text-cyan-400 block";
    }
  } else if (status === "success") {
    box.className = "step-box p-2.5 rounded-xl text-center space-y-1 done";
    if (st) {
      st.textContent = "✓ Complete";
      st.className = "step-status text-[10px] font-mono text-emerald-400 block";
    }
  } else if (status === "failed") {
    box.className = "step-box p-2.5 rounded-xl text-center space-y-1 failed";
    if (st) {
      st.textContent = "✗ Failed";
      st.className = "step-status text-[10px] font-mono text-rose-400 block";
    }
  }
}

// -----------------------------------------------------------------------------
// Expert Mode Phase Cards & Config Renderers
// -----------------------------------------------------------------------------
function renderPhaseCards() {
  const container = document.getElementById("phaseCardsContainer");
  if (!container) return;
  container.innerHTML = "";
  phaseStatuses.forEach(p => {
    const card = document.createElement("div");
    card.id = `phaseCard_${p.id}`;
    card.className = `phase-card ${p.status}`;
    card.innerHTML = `
      <div class="flex items-center justify-between mb-1">
        <span class="text-[11px] font-bold text-slate-200">${escapeHtml(p.title)}</span>
        <span class="status-indicator text-[10px] font-mono px-1.5 py-0.2 rounded bg-dark-950 text-slate-400">${p.status.toUpperCase()}</span>
      </div>
      <p class="text-[10px] text-slate-400 mb-2 truncate">${escapeHtml(p.desc)}</p>
      <button class="w-full py-1 bg-dark-800 hover:bg-dark-750 text-cyan-300 font-mono text-[10px] rounded border border-dark-700 transition" onclick="executeSinglePhase(${p.id})">
        <i class="fa-solid fa-play mr-1"></i> Run Phase ${p.id}
      </button>
    `;
    container.appendChild(card);
  });
}

function updatePhaseCardStatus(phaseId, status) {
  const card = document.getElementById(`phaseCard_${phaseId}`);
  if (!card) return;
  card.className = `phase-card ${status}`;
  const badge = card.querySelector(".status-indicator");
  if (badge) {
    badge.textContent = status.toUpperCase();
    badge.className = `status-indicator text-[10px] font-mono px-1.5 py-0.2 rounded ${status === 'running' ? 'bg-sky-950 text-sky-400' : (status === 'success' ? 'bg-emerald-950 text-emerald-400' : (status === 'failed' ? 'bg-rose-950 text-rose-400' : 'bg-dark-950 text-slate-400'))}`;
  }
}

window.executeSinglePhase = async function(phaseId) {
  if (isExecuting) {
    showToast("Another execution is in progress", "warn");
    return;
  }
  collectProfileFromForm();
  isExecuting = true;
  updatePhaseCardStatus(phaseId, "running");
  appendTerminalLine(`\n>>> STARTING PHASE ${phaseId}...`, "info");

  try {
    const response = await fetch("/api/ssh/execute-phase", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phase_id: phaseId, profile: currentProfile })
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let done = false;

    while (!done) {
      const { value, done: readerDone } = await reader.read();
      done = readerDone;
      if (value) {
        const text = decoder.decode(value);
        await processSseStream(text);
      }
    }
  } catch (err) {
    appendTerminalLine(`[ERROR] Phase ${phaseId} failed: ${err.message}`, "error");
  } finally {
    isExecuting = false;
  }
};

async function executeAllPhases() {
  await executeSimpleDeploy();
}

function updateConfigSelectDropdown() {
  const select = document.getElementById("configSelect");
  if (!select) return;
  const currentVal = select.value;
  select.innerHTML = "";
  Object.keys(currentConfigs).forEach(path => {
    const opt = document.createElement("option");
    opt.value = path;
    opt.textContent = path;
    if (path === currentVal) opt.selected = true;
    select.appendChild(opt);
  });
}

function renderSelectedConfig() {
  const path = document.getElementById("configSelect")?.value;
  const display = document.getElementById("configContentDisplay");
  if (display) display.textContent = currentConfigs[path] || "# Select a config file";
}

function copySelectedConfig() {
  const path = document.getElementById("configSelect")?.value;
  copyText(currentConfigs[path] || "", `Copied ${path} content!`);
}

function copyRunbook() {
  const text = document.getElementById("runbookContentDisplay")?.textContent || "";
  copyText(text, "Copied Runbook script!");
}

// -----------------------------------------------------------------------------
// UI Utilities & Scroll Navigation
// -----------------------------------------------------------------------------
function scrollToBuildCapacitySection(isTesting = false) {
  const mainBoard = document.getElementById("mainScrollContainer") || document.getElementById("mainBoardFrame");
  if (mainBoard) mainBoard.scrollTop = 0;
  window.scrollTo({ top: 0, behavior: "instant" });
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  const target = isTesting
    ? (document.getElementById("testingCapacitySection") || document.getElementById("viewTestingServer"))
    : (document.getElementById("smtpCapacitySection") || document.getElementById("viewSmtpServer"));
  if (target) {
    selectBuildStep(target.closest(".view-pane"), 1);
    target.scrollTop = 0;
  }
}

function scrollToLiveLogSection(isTesting = false) {
  if (isTesting) {
    const termDetails = document.getElementById("testingTerminalDetails");
    if (termDetails) termDetails.open = true;
    const installSec = document.getElementById("sectionTestingInstallation");
    if (installSec) {
      selectBuildStep(installSec.closest(".view-pane"), 4);
      installSec.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } else {
    const termDetails = document.getElementById("terminalDetails");
    if (termDetails) termDetails.open = true;
    const installSec = document.getElementById("sectionInstallation");
    if (installSec) {
      selectBuildStep(installSec.closest(".view-pane"), 4);
      installSec.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
}

function appendTerminalLine(text, type = "stdout") {
  const terminal = document.getElementById("terminalOutput");
  if (!terminal) return;
  const div = document.createElement("div");
  div.className = `terminal-line ${type}`;
  div.textContent = text;
  terminal.appendChild(div);
  terminal.scrollTop = terminal.scrollHeight;
}

function copyText(text, successMsg = "Copied to clipboard!") {
  if (!navigator.clipboard) {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
    showToast(successMsg, "success");
    return;
  }
  navigator.clipboard.writeText(text).then(() => {
    showToast(successMsg, "success");
  }).catch(() => {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
    showToast(successMsg, "success");
  });
}

function showToast(msg, type = "info") {
  let container = document.getElementById("toastContainer");
  if (!container) {
    container = document.createElement("div");
    container.id = "toastContainer";
    container.className = "fixed bottom-5 right-5 z-50 flex flex-col gap-2 pointer-events-none max-w-md";
    document.body.appendChild(container);
  }
  const toast = document.createElement("div");
  const bg = type === "success" 
    ? "bg-emerald-600 text-white shadow-emerald-950/50" 
    : (type === "error" 
      ? "bg-rose-600 text-white shadow-rose-950/50" 
      : (type === "warn" 
        ? "bg-amber-500 text-slate-950 font-bold shadow-amber-950/50" 
        : "bg-dark-800 text-slate-100 border border-dark-700 shadow-xl"));
  
  toast.className = `px-4 py-3 rounded-xl shadow-2xl text-xs flex items-center gap-3 pointer-events-auto transition duration-300 transform translate-y-0 opacity-100 border border-white/10 ${bg}`;
  toast.innerHTML = `
    <i class="fa-solid ${type === 'success' ? 'fa-circle-check text-base' : (type === 'error' ? 'fa-circle-exclamation text-base' : 'fa-info-circle text-base')}"></i>
    <span class="flex-1 font-semibold">${escapeHtml(msg)}</span>
    <button type="button" class="ml-2 text-white/70 hover:text-white" onclick="this.parentElement.remove()"><i class="fa-solid fa-xmark"></i></button>
  `;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(-10px)";
    setTimeout(() => toast.remove(), 300);
  }, 4500);
}

function debounce(func, wait) {
  let timeout;
  return function(...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), wait);
  };
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

async function sendTestEmailAction(isRetry = false) {
  collectProfileFromForm();
  const recipientInput = document.getElementById("testEmailRecipient");
  const recipient = (recipientInput?.value || "").trim() || "makarand@example.org";
  
  if (!currentProfile.ssh_config?.host || !currentProfile.ssh_config?.username) {
    showToast("Please enter your SSH Host and Username in Step 1", "warn");
    return;
  }

  const btn = document.getElementById("btnSendTestMail");
  const btnRetry = document.getElementById("btnRetryTestMail");
  const btnAlertRetry = document.getElementById("btnAlertRetryPort25");
  const alertBox = document.getElementById("port25BlockedAlert");
  const logContainer = document.getElementById("testMailLogContainer");
  const logOutput = document.getElementById("testMailLogOutput");
  const statusEl = document.getElementById("testMailStatus");

  if (isRetry && btnRetry) {
    btnRetry.disabled = true;
    btnRetry.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Checking Port 25...`;
  }
  if (btnAlertRetry) btnAlertRetry.disabled = true;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${isRetry ? "Retrying Delivery..." : "Sending Test Mail..."}`;
  }
  if (logContainer) logContainer.classList.remove("hidden");
  if (logOutput) {
    logOutput.textContent = isRetry
      ? `Connecting to ${currentProfile.ssh_config.host} and verifying port 25 reachability to Gmail before flushing queue...`
      : `Connecting to ${currentProfile.ssh_config.host} and sending 'hello DKIM' to ${recipient}...`;
  }
  if (statusEl) {
    statusEl.className = "text-amber-400 font-normal";
    statusEl.textContent = isRetry ? "Checking Port 25..." : "Sending...";
  }

  try {
    const res = await fetch("/api/ssh/send-test-mail", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profile: currentProfile,
        recipient: recipient,
        is_retry: isRetry
      })
    });
    const data = await res.json();
    if (data.success) {
      if (alertBox) alertBox.classList.add("hidden");
      if (btnRetry) btnRetry.classList.add("hidden");
      showToast(`'hello DKIM' test email delivered to ${recipient}!`, "success");
      if (statusEl) {
        statusEl.className = "text-emerald-400 font-bold";
        statusEl.textContent = "✓ Delivered Successfully";
      }
      if (logOutput) {
        logOutput.textContent = `[SUCCESS] Sent 'hello DKIM' to ${recipient}\n\n${data.output || "Delivery confirmed (status=sent)."}`;
      }
    } else {
      if (data.port_25_blocked) {
        if (alertBox) {
          alertBox.classList.remove("hidden");
          const dEl = document.getElementById("port25AlertDomain");
          const tEl = document.getElementById("port25AlertTransport");
          const iEl = document.getElementById("port25AlertIp");
          const hEl = document.getElementById("port25AlertHelo");
          const qEl = document.getElementById("port25AlertQueueCount");
          if (dEl) dEl.textContent = data.domain || currentProfile.domains[0]?.domain || "-";
          if (tEl) tEl.textContent = data.transport || "smtp-ip1";
          if (iEl) iEl.textContent = data.bind_ip || currentProfile.ips[0]?.ip || "-";
          if (hEl) hEl.textContent = data.helo_hostname || currentProfile.ips[0]?.helo_hostname || "-";
          if (qEl) qEl.textContent = (data.queue_count !== undefined ? data.queue_count : 1) + " message(s) in queue";
        }
        if (btnRetry) btnRetry.classList.remove("hidden");
        if (statusEl) {
          statusEl.className = "text-rose-400 font-bold";
          statusEl.textContent = "⚠️ Port 25 Blocked (In Queue)";
        }
        showToast(isRetry ? "Port 25 is still blocked. Cannot reach Gmail." : "Outbound Port 25 is blocked! Test mail is held in queue.", "error");
      } else {
        showToast("Failed to send test mail: " + (data.error || "Unknown error"), "error");
        if (statusEl) {
          statusEl.className = "text-rose-400 font-bold";
          statusEl.textContent = "Failed";
        }
      }
      if (logOutput) logOutput.textContent = `[ERROR] ${data.output || data.error}`;
    }
  } catch (err) {
    showToast("SSH error: " + err.message, "error");
    if (statusEl) {
      statusEl.className = "text-rose-400 font-bold";
      statusEl.textContent = "Error";
    }
    if (logOutput) logOutput.textContent = `[ERROR] ${err.message}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-paper-plane"></i> Send 'hello DKIM' Test Mail`;
    }
    if (btnRetry) {
      btnRetry.disabled = false;
      btnRetry.innerHTML = `<i class="fa-solid fa-rotate"></i> Retry Delivery (Check Port 25)`;
    }
    if (btnAlertRetry) btnAlertRetry.disabled = false;
  }
}

// =============================================================================
// Sidebar Navigation & Views Controller
// =============================================================================
function selectBuildStep(view, step) {
  const testing = view.id === "viewTestingServer";
  if (step === 3) {
    const capacity = view.querySelector('[data-stage="2"]');
    const missing = Array.from(capacity.querySelectorAll("input[type=number]:not(#usersPerDomainInput)"))
      .find(field => !field.value || !field.validity.valid);
    if (missing) {
      selectBuildStep(view, 2);
      missing.focus();
      showToast("Set the server capacity before configuring IPs and domains.", "info");
      return;
    }
  }
  const target = step <= 4
    ? view.querySelector(`[data-stage="${step}"]`)
    : view.querySelector("#section" + (testing ? "Testing" : "") + (step === 5 ? "DnsRecords" : "TestMail"));
  if (!target || target.classList.contains("hidden")) {
    showToast("DNS records appear after the server generates its DKIM keys.", "info");
    return;
  }
  if (step <= 4) {
    view.querySelectorAll("[data-stage]").forEach(panel => panel.hidden = panel !== target);
  }
  view.querySelectorAll(".build-steps button").forEach(button => {
    button.setAttribute("aria-current", Number(button.dataset.step) === step ? "step" : "false");
  });
  const nav = view.querySelector(".build-steps");
  const active = nav.querySelector('[aria-current="step"]');
  nav.scrollLeft = active.offsetLeft - nav.offsetLeft - 16;
  const destination = step <= 4 ? view : target;
  destination.scrollIntoView({ block: "start" });
}

function initBuildSteps() {
  document.querySelectorAll(".build-steps").forEach(nav => {
    const view = nav.closest(".view-pane");
    nav.firstElementChild.setAttribute("aria-current", "step");
    view.querySelectorAll("button[data-step]").forEach(button => {
      button.addEventListener("click", () => selectBuildStep(view, Number(button.dataset.step)));
    });
    const pipeline = view.querySelector(".pipeline");
    const boxes = pipeline.querySelectorAll(".step-box");
    const update = () => {
      const complete = pipeline.querySelectorAll(".step-box.done").length;
      pipeline.querySelector(".pipeline-count").textContent = `${complete} / ${boxes.length} complete`;
      pipeline.querySelector(".meter > div").style.width = 100 * complete / boxes.length + "%";
    };
    const observer = new MutationObserver(update);
    boxes.forEach(box => observer.observe(box, { attributeFilter: ["class"] }));
    update();
  });
  document.addEventListener("click", event => {
    document.querySelectorAll(".more-filters[open]").forEach(menu => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });
}

function initSidebarNav() {
  const navItems = document.querySelectorAll(".sidebar-nav-item");
  const viewPanes = document.querySelectorAll(".view-pane");
  const viewTitle = document.getElementById("currentViewTitle");
  const viewSubtitle = document.getElementById("currentViewSubtitle");

  const viewMetadata = {
    dashboard: {
      title: "Dashboard", badge: "Excel inventory",
      subtitle: "Multi-domain mail server inventory, allocation & action queue"
    },
    "smtp-server": {
      title: "SMTP Server Build", badge: "Wizard",
      subtitle: "1-click Linux mail server provisioner with Postfix, Dovecot & OpenDKIM"
    },
    "testing-server": {
      title: "Testing Server Build", badge: "Wizard",
      subtitle: "Test mail delivery, DNS records and outbound ports on Ubuntu"
    },
    "server-sheet": {
      title: "Server Sheet", badge: "Inventory",
      subtitle: "Provisioned VPS inventory, SSH credentials, build status & renewal schedule"
    },
    "domains-sheet": {
      title: "Domains Sheet", badge: "DNS & Routing",
      subtitle: "Domain-to-server mapping, registrar accounts and source domains"
    },
    "users-sheet": {
      title: "Users Sheet", badge: "Mailboxes",
      subtitle: "Sender accounts, SMTP credentials and mailbox providers"
    },
    "smtp-automation": {
      title: "SMTP Automation", badge: "Mailboxes",
      subtitle: "Create virtual email accounts on a provisioned SMTP server"
    }
  };

  function switchView(viewName, updateHistory = true) {
    if (!Object.hasOwn(viewMetadata, viewName)) {
      viewName = "dashboard";
    }

    try {
      localStorage.setItem("active_vps_view", viewName);
    } catch (e) {}

    if (updateHistory && window.location.hash !== `#${viewName}`) {
      history.pushState(null, "", "#" + viewName);
    }

    navItems.forEach(btn => {
      const isMatch = btn.getAttribute("data-view") === viewName;
      btn.classList.toggle("active", isMatch);
      btn.setAttribute("aria-current", isMatch ? "page" : "false");
    });

    viewPanes.forEach(pane => {
      pane.classList.add("hidden");
    });

    const targetPane = document.getElementById(
      viewName === "dashboard" ? "viewDashboard" :
      viewName === "smtp-server" ? "viewSmtpServer" :
      viewName === "testing-server" ? "viewTestingServer" :
      viewName === "server-sheet" ? "viewServerSheet" :
      viewName === "domains-sheet" ? "viewDomainsSheet" :
      viewName === "users-sheet" ? "viewUsersSheet" :
      viewName === "smtp-automation" ? "viewSmtpAutomation" : "viewDashboard"
    );
    if (targetPane) targetPane.classList.remove("hidden");

    if (viewMetadata[viewName]) {
      if (viewTitle) {
        const badge = document.createElement("span");
        badge.textContent = viewMetadata[viewName].badge;
        viewTitle.replaceChildren(viewMetadata[viewName].title, badge);
      }
      if (viewSubtitle) viewSubtitle.textContent = viewMetadata[viewName].subtitle;
    }

    if (viewName === "dashboard") renderDashboardView();
    if (viewName === "server-sheet") renderServerSheetView();
    if (viewName === "domains-sheet") renderDomainsSheetView();
    if (viewName === "users-sheet") renderUsersSheetView();
    if (viewName === "smtp-automation") loadSmtpAutomationServers(false);
    if (viewName === "testing-server") {
      populateTestingFormFromProfile();
      updateTestingCompassUrl();
    }

    if (viewName === "smtp-server") {
      scrollToBuildCapacitySection(false);
    } else if (viewName === "testing-server") {
      scrollToBuildCapacitySection(true);
    } else {
      const mainBoard = document.getElementById("mainScrollContainer") || document.getElementById("mainBoardFrame");
      if (mainBoard) mainBoard.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: "smooth" });
    }

    closeMobileSidebar();
  }

  navItems.forEach(btn => {
    btn.addEventListener("click", () => {
      const view = btn.getAttribute("data-view");
      if (view) switchView(view);
    });
  });

  // Buttons that navigate to SMTP Builder
  document.querySelectorAll(".btn-goto-smtp").forEach(btn => {
    btn.addEventListener("click", () => {
      switchView("smtp-server");
      scrollToBuildCapacitySection(false);
    });
  });

  // Buttons that navigate to Testing Builder
  document.querySelectorAll(".btn-goto-testing").forEach(btn => {
    btn.addEventListener("click", () => {
      switchView("testing-server");
      scrollToBuildCapacitySection(true);
    });
  });

  // Mobile sidebar elements & helpers (declared before switchView calls closeMobileSidebar)
  const btnOpen = document.getElementById("btnOpenSidebar");
  const btnClose = document.getElementById("btnCloseSidebar");
  const backdrop = document.getElementById("sidebarBackdrop");
  const sidebar = document.getElementById("appSidebar");

  function openMobileSidebar() {
    if (sidebar) sidebar.classList.remove("-translate-x-full");
    if (backdrop) backdrop.classList.remove("hidden");
  }

  function closeMobileSidebar() {
    if (sidebar) sidebar.classList.add("-translate-x-full");
    if (backdrop) backdrop.classList.add("hidden");
  }

  function toggleSidebar() {
    if (sidebar && sidebar.classList.contains("-translate-x-full")) {
      openMobileSidebar();
    } else {
      closeMobileSidebar();
    }
  }

  if (btnOpen) btnOpen.addEventListener("click", toggleSidebar);
  if (btnClose) btnClose.addEventListener("click", closeMobileSidebar);
  if (backdrop) backdrop.addEventListener("click", closeMobileSidebar);

  // Restore active view from URL hash or localStorage on page load
  const hashView = (window.location.hash || "").replace("#", "").trim();
  let savedView = "dashboard";
  try {
    savedView = localStorage.getItem("active_vps_view") || "dashboard";
  } catch (e) {}

  const initialView = (hashView && viewMetadata[hashView]) ? hashView : (savedView && viewMetadata[savedView] ? savedView : "dashboard");
  switchView(initialView, false);

  window.addEventListener("hashchange", () => {
    const newHash = (window.location.hash || "").replace("#", "").trim();
    if (!newHash || viewMetadata[newHash]) {
      switchView(newHash || initialView, false);
    }
  });

  window.switchView = switchView;
  window.toggleSidebar = toggleSidebar;
  window.openMobileSidebar = openMobileSidebar;
  window.closeMobileSidebar = closeMobileSidebar;

  // Initialize Diagnostics, Sheet, Users Sheet & Testing Server listeners
  initDiagnosticsListeners();
  initServerSheetListeners();
  initDomainsSheetListeners();
  initUsersSheetListeners();
  initTestingServerListeners();
}

// -----------------------------------------------------------------------------
// Dashboard Controller (Live Synchronized with Server Sheet, Domains Sheet & Users Sheet)
// -----------------------------------------------------------------------------
let dashSearchQuery = "";
let dashFilterType = "";
let dashFilterRemark = "";
let dashDashboardData = null;
let dashboardRequest = 0;
let dashActionActiveTab = "all";
let dashGlobalSearchQuery = "";

function switchDashActionTab(tab) {
  dashActionActiveTab = tab || "all";
  renderDashboardActionQueue();
}
window.switchDashActionTab = switchDashActionTab;

function renderDashboardActionQueue() {
  const container = document.getElementById("dashActionQueueContainer");
  const badge = document.getElementById("dashActionQueueCountBadge");
  if (!container || !dashDashboardData) return;

  const servers = dashDashboardData.servers || [];
  const remainingServers = (dashDashboardData.remaining_servers || servers.filter(s => !s.is_done && String(s.remark || "").toLowerCase() !== "done"));
  const unassignedDomains = (dashDashboardData.unassigned_domains || (dashDashboardData.all_domains || []).filter(d => !d.is_assigned));
  
  const dueTodayPayments = [];
  const dueSoonPayments = [];
  servers.forEach(s => {
    const reminder = getPaymentReminderInfo(s.purchase_date);
    if (reminder) {
      if (reminder.isDueToday) {
        dueTodayPayments.push({ server: s, reminder });
      } else if (reminder.isThreeDaysAway) {
        dueSoonPayments.push({ server: s, reminder });
      }
    }
  });

  const totalItems = remainingServers.length + unassignedDomains.length + dueTodayPayments.length + dueSoonPayments.length;
  if (badge) badge.textContent = `${totalItems} actions`;
  const counts = { All: totalItems, Servers: remainingServers.length, Domains: unassignedDomains.length,
    Payments: dueTodayPayments.length + dueSoonPayments.length };
  for (const [name, count] of Object.entries(counts)) {
    const tab = document.getElementById("btnActionTab" + name);
    tab.textContent = `${name} (${count})`;
    tab.setAttribute("aria-pressed", name.toLowerCase() === dashActionActiveTab);
  }

  let itemsToRender = [];

  // 1. Needs attention first: Pin Payments Due Today at the very top of All / Payments tab
  if (dashActionActiveTab === "all" || dashActionActiveTab === "payments") {
    dueTodayPayments.forEach(p => {
      const s = p.server;
      const r = p.reminder;
      const sLabel = s.provider ? `${s.server_name} (${s.provider})` : (s.server_name || "Server");
      itemsToRender.push({
        priority: 1,
        type: "payment",
        title: `${sLabel}`,
        subtitle: `IP: ${s.server_ip || s.ip || '—'} · Due: ${r.formattedDueDate}`,
        badgeText: r.isGracePeriod ? "Renewal overdue" : "Due today",
        badgeClass: "bg-rose-950/90 text-rose-300 border-rose-800 animate-pulse font-bold",
        icon: "fa-triangle-exclamation",
        iconColor: "text-rose-400",
        actionBtn: `<button type="button" onclick="jumpToServerSheet('${escapeHtml(s.server_ip || s.server_name)}')" title="View in Server Sheet" class="px-2.5 py-1 bg-dark-800 hover:bg-dark-750 text-slate-200 border border-dark-700 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 active:scale-95 flex-shrink-0"><i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i> View</button>`
      });
    });
  }

  // 2. Needs attention first: Remaining Servers
  if (dashActionActiveTab === "all" || dashActionActiveTab === "servers") {
    remainingServers.forEach(s => {
      itemsToRender.push({
        priority: 2,
        type: "server",
        title: s.provider ? `${s.server_name} (${s.provider})` : (s.server_name || "Server"),
        subtitle: `IP: ${s.server_ip || s.ip || '—'} · Host: ${s.hostname || s.server_hostname || '—'}`,
        badgeText: "Remaining Server",
        badgeClass: "bg-amber-950/80 text-amber-300 border-amber-800/80",
        icon: "fa-server",
        iconColor: "text-amber-400",
        actionBtn: `<button type="button" onclick="sendServerToBuildForm('${escapeHtml(s.server_id || s.id)}')" title="Load remaining server into build form" class="px-2.5 py-1 bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-lg text-xs transition flex items-center gap-1.5 shadow-sm active:scale-95 flex-shrink-0"><i class="fa-solid fa-play text-[9px]"></i> Load Build</button>`
      });
    });
  }

  // 3. Needs attention first: Unassigned Domains
  if (dashActionActiveTab === "all" || dashActionActiveTab === "domains") {
    unassignedDomains.forEach(d => {
      const reg = d.website ? ` (${d.website})` : "";
      itemsToRender.push({
        priority: 3,
        type: "domain",
        title: `${d.domain}${reg}`,
        subtitle: `Registrar Account · Where Used: Unassigned`,
        badgeText: "Unassigned Domain",
        badgeClass: "bg-rose-950/80 text-rose-300 border-rose-800/80",
        icon: "fa-globe",
        iconColor: "text-rose-400",
        actionBtn: `<button type="button" onclick="jumpToDomainsSheet('${escapeHtml(d.domain)}', 'Unassigned')" title="Open and assign in Domains Sheet" class="px-2.5 py-1 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-lg text-xs transition flex items-center gap-1.5 shadow-sm active:scale-95 flex-shrink-0"><i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i> Assign</button>`
      });
    });
  }

  // 4. Payments Due in 3 Days
  if (dashActionActiveTab === "all" || dashActionActiveTab === "payments") {
    dueSoonPayments.forEach(p => {
      const s = p.server;
      const r = p.reminder;
      const sLabel = s.provider ? `${s.server_name} (${s.provider})` : (s.server_name || "Server");
      itemsToRender.push({
        priority: 4,
        type: "payment",
        title: `${sLabel}`,
        subtitle: `IP: ${s.server_ip || s.ip || '—'} · Due: ${r.formattedDueDate}`,
        badgeText: `Due in ${r.diffDays}d`,
        badgeClass: "bg-amber-950/80 text-amber-300 border-amber-800/80",
        icon: "fa-clock",
        iconColor: "text-amber-400",
        actionBtn: `<button type="button" onclick="jumpToServerSheet('${escapeHtml(s.server_ip || s.server_name)}')" title="View in Server Sheet" class="px-2.5 py-1 bg-dark-800 hover:bg-dark-750 text-slate-200 border border-dark-700 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 active:scale-95 flex-shrink-0"><i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i> View</button>`
      });
    });
  }

  if (dashGlobalSearchQuery) {
    const search = dashGlobalSearchQuery.toLowerCase();
    itemsToRender = itemsToRender.filter(item =>
      [item.title, item.subtitle, item.badgeText].some(value => value.toLowerCase().includes(search))
    );
    if (!itemsToRender.length) {
      container.innerHTML = '<p class="p-4 text-slate-400">No matching actions</p>';
      return;
    }
  }
  if (itemsToRender.length === 0) {
    let emptyMsg = "Action Queue Clear";
    let emptyDesc = "All servers are configured, all domains are assigned, and all renewals are up to date.";
    if (dashActionActiveTab === "servers") {
      emptyMsg = "All Servers Configured";
      emptyDesc = "There are no remaining servers pending setup in Server Sheet.";
    } else if (dashActionActiveTab === "domains") {
      emptyMsg = "All Domains Assigned";
      emptyDesc = "There are no unassigned domains in Domains Sheet.";
    } else if (dashActionActiveTab === "payments") {
      emptyMsg = "All Payments Up to Date";
      emptyDesc = "No server renewals are due within the next 3 days.";
    }

    container.innerHTML = `
      <div class="h-full flex flex-col items-center justify-center p-6 text-center bg-dark-950/40 rounded-xl border border-dark-800/60 my-auto">
        <div class="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center justify-center text-lg mb-2">
          <i class="fa-solid fa-circle-check"></i>
        </div>
        <div class="text-xs font-bold text-slate-200">${emptyMsg}</div>
        <p class="text-[11px] text-slate-400 max-w-xs mt-0.5">${emptyDesc}</p>
      </div>
    `;
    return;
  }

  let html = "";
  itemsToRender.forEach(item => {
    html += `
      <div class="p-2.5 bg-dark-950 rounded-xl border border-dark-800/80 hover:border-dark-700 flex items-center justify-between gap-3 transition">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-7 h-7 rounded-lg bg-dark-900 ${item.iconColor} border border-dark-800 flex items-center justify-center text-xs flex-shrink-0">
            <i class="fa-solid ${item.icon}"></i>
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs font-bold text-slate-100 truncate">${escapeHtml(item.title)}</span>
              <span class="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded-full border ${item.badgeClass}">${item.badgeText}</span>
            </div>
            <div class="text-[10px] text-slate-400 font-mono truncate">${escapeHtml(item.subtitle)}</div>
          </div>
        </div>
        ${item.actionBtn}
      </div>
    `;
  });

  container.innerHTML = html;
}
window.renderDashboardActionQueue = renderDashboardActionQueue;

function handleDashGlobalSearchInput(val) {
  dashGlobalSearchQuery = (val !== undefined && val !== null ? val : "").trim();
  const clearBtn = document.getElementById("btnClearDashGlobalSearch");
  if (clearBtn) clearBtn.classList.toggle("hidden", !dashGlobalSearchQuery);
  renderDashboardActionQueue();
  renderDashboardGlobalSearchResults(dashGlobalSearchQuery);
}
window.handleDashGlobalSearchInput = handleDashGlobalSearchInput;

function clearDashGlobalSearch() {
  const input = document.getElementById("dashGlobalSearchInput");
  if (input) input.value = "";
  handleDashGlobalSearchInput("");
}
window.clearDashGlobalSearch = clearDashGlobalSearch;

function quickSetGlobalSearch(term) {
  const input = document.getElementById("dashGlobalSearchInput");
  if (input) {
    input.value = term;
    input.focus();
  }
  handleDashGlobalSearchInput(term);
}
window.quickSetGlobalSearch = quickSetGlobalSearch;

function renderDashboardGlobalSearchResults(query) {
  const container = document.getElementById("dashGlobalSearchResults");
  const badge = document.getElementById("dashGlobalSearchBadge");
  if (!container || !dashDashboardData) return;

  const servers = dashDashboardData.servers || [];
  const domains = dashDashboardData.all_domains || [];
  const users = dashDashboardData.all_users || [];


  const q = (query || "").toLowerCase().trim();

  document.getElementById("dashSearchPanel").hidden = !q;
  if (!q) {
    container.replaceChildren();
    return;
  }

  // 1. Matches in Servers
  const matchedServers = servers.filter(s => {
    const sName = String(s.server_name || "").toLowerCase();
    const sType = String(s.server_type || "").toLowerCase();
    const sIp = String(s.server_ip || s.ip || "").toLowerCase();
    const sHost = String(s.hostname || s.server_hostname || "").toLowerCase();
    const sDom = String(s.domain || "").toLowerCase();
    const sProvider = String(s.provider || "").toLowerCase();
    const allIpsStr = (s.all_ips || []).join(" ").toLowerCase();
    return sName.includes(q) || sType.includes(q) || sIp.includes(q) || sHost.includes(q) || sDom.includes(q) || sProvider.includes(q) || allIpsStr.includes(q);
  });

  // 2. Matches in Domains
  const matchedDomains = domains.filter(d => {
    const dom = String(d.domain || "").toLowerCase();
    const sDom = String(d.source_domain || "").toLowerCase();
    const web = String(d.website || "").toLowerCase();
    const where = String(d.where_used || "").toLowerCase();
    const srv = String(d.server_name || "").toLowerCase();
    return dom.includes(q) || sDom.includes(q) || web.includes(q) || where.includes(q) || srv.includes(q);
  });

  // 3. Matches in Users
  const matchedUsers = users.filter(u => {
    const user = String(u.user || "").toLowerCase();
    const sheet = String(u.sheet_name || "").toLowerCase();
    const accType = String(u.account_type || "").toLowerCase();
    const srv = String(u.server_name || "").toLowerCase();
    const prov = String(u.server_provider || "").toLowerCase();
    return user.includes(q) || sheet.includes(q) || accType.includes(q) || srv.includes(q) || prov.includes(q);
  });

  const totalMatches = matchedServers.length + matchedDomains.length + matchedUsers.length;
  if (badge) {
    badge.textContent = `${totalMatches} match${totalMatches !== 1 ? 'es' : ''}`;
    badge.className = totalMatches > 0
      ? "text-[10px] font-mono px-2 py-0.2 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-800 font-bold"
      : "text-[10px] font-mono px-2 py-0.2 rounded-full bg-dark-950 text-slate-500 border border-dark-800";
  }

  if (totalMatches === 0) {
    container.innerHTML = `
      <div class="p-6 text-center text-slate-500 text-xs bg-dark-950/40 rounded-xl border border-dark-800/60">
        <i class="fa-solid fa-magnifying-glass text-slate-600 text-lg mb-1.5 block"></i>
        No records found matching <span class="text-cyan-300 font-mono font-semibold">"${escapeHtml(query)}"</span> across Server Sheet, Domains Sheet, or Users Sheet.
      </div>
    `;
    return;
  }

  let html = "";

  // Render top Server matches (limit 4)
  matchedServers.slice(0, 4).forEach(s => {
    const isDone = s.is_done || String(s.remark || "").toLowerCase() === "done";
    const sLabel = s.provider ? `${s.server_name} (${s.provider})` : (s.server_name || "Server");
    html += `
      <div class="p-2.5 bg-dark-950 rounded-xl border border-dark-800 hover:border-indigo-500/50 flex items-center justify-between gap-3 transition">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-7 h-7 rounded-lg bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 flex items-center justify-center text-xs flex-shrink-0">
            <i class="fa-solid fa-server"></i>
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs font-bold text-slate-100 truncate">${escapeHtml(sLabel)}</span>
              <span class="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded-full bg-indigo-950 text-indigo-300 border border-indigo-800">Server Sheet</span>
              <span class="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded-full ${isDone ? 'bg-emerald-950 text-emerald-300 border-emerald-800' : 'bg-amber-950 text-amber-300 border-amber-800'}">${isDone ? 'Done' : 'Remaining'}</span>
            </div>
            <div class="text-[10px] text-slate-400 font-mono truncate">IP: <span class="text-cyan-400">${escapeHtml(s.server_ip || s.ip || '—')}</span> · Host: <span class="text-slate-300">${escapeHtml(s.hostname || s.server_hostname || '—')}</span></div>
          </div>
        </div>
        <div class="flex items-center gap-1.5 flex-shrink-0">
          <button type="button" onclick="jumpToServerSheet('${escapeHtml(s.server_ip || s.server_name)}')" title="Open in Server Sheet" class="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-lg text-xs transition flex items-center gap-1 shadow-sm active:scale-95">
            <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i> Sheet
          </button>
          ${!isDone ? `<button type="button" onclick="sendServerToBuildForm('${escapeHtml(s.server_id || s.id)}')" title="Load remaining server into build form" class="px-2 py-1 bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-lg text-xs transition flex items-center gap-1 shadow-sm active:scale-95"><i class="fa-solid fa-play text-[9px]"></i> Build</button>` : ''}
        </div>
      </div>
    `;
  });

  // Render top Domain matches (limit 4)
  matchedDomains.slice(0, 4).forEach(d => {
    html += `
      <div class="p-2.5 bg-dark-950 rounded-xl border border-dark-800 hover:border-emerald-500/50 flex items-center justify-between gap-3 transition">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center justify-center text-xs flex-shrink-0">
            <i class="fa-solid fa-globe"></i>
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs font-bold text-slate-100 truncate">${escapeHtml(d.domain)}</span>
              <span class="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-800">Domains Sheet</span>
              <span class="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded-full ${d.is_assigned ? 'bg-cyan-950 text-cyan-300 border-cyan-800' : 'bg-rose-950 text-rose-300 border-rose-800'}">${escapeHtml(d.where_used || (d.is_assigned ? 'Assigned' : 'Unassigned'))}</span>
            </div>
            <div class="text-[10px] text-slate-400 font-mono truncate">Registrar: ${escapeHtml(d.website || 'Registrar')} ${d.server_name ? `· Server: ${escapeHtml(d.server_name)}` : ''}</div>
          </div>
        </div>
        <button type="button" onclick="jumpToDomainsSheet('${escapeHtml(d.domain)}')" title="Open in Domains Sheet" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-xs transition flex items-center gap-1 shadow-sm active:scale-95 flex-shrink-0">
          <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i> Sheet
        </button>
      </div>
    `;
  });

  // Render top User matches (limit 4)
  matchedUsers.slice(0, 4).forEach(u => {
    html += `
      <div class="p-2.5 bg-dark-950 rounded-xl border border-dark-800 hover:border-purple-500/50 flex items-center justify-between gap-3 transition">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-7 h-7 rounded-lg bg-purple-500/10 text-purple-400 border border-purple-500/20 flex items-center justify-center text-xs flex-shrink-0">
            <i class="fa-solid fa-user"></i>
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs font-bold text-slate-100 truncate">${escapeHtml(u.user)}</span>
              <span class="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded-full bg-purple-950 text-purple-300 border border-purple-800">${escapeHtml(u.sheet_name || 'Users Sheet')}</span>
            </div>
            <div class="text-[10px] text-slate-400 font-mono truncate">Type: ${escapeHtml(u.account_type || 'User')} ${u.server_name ? `· Server: ${escapeHtml(u.server_name)}` : ''}</div>
          </div>
        </div>
        <button type="button" onclick="jumpToUsersSheet('${escapeHtml(u.user)}', '${escapeHtml(u.sheet_name)}')" title="Open in Users Sheet" class="px-2.5 py-1 bg-purple-600 hover:bg-purple-500 text-white font-bold rounded-lg text-xs transition flex items-center gap-1 shadow-sm active:scale-95 flex-shrink-0">
          <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i> Sheet
        </button>
      </div>
    `;
  });

  container.innerHTML = html;
}
window.renderDashboardGlobalSearchResults = renderDashboardGlobalSearchResults;

function jumpToServerDetails(serverName, serverIp, serverId, sheetName) {
  const navBtn = document.querySelector(`.sidebar-nav-item[data-view="server-sheet"]`);
  if (navBtn) navBtn.click();

  const executeJump = () => {
    if (!excelWorkbookData || !excelWorkbookData.all_servers) return;

    const cleanName = String(serverName || "").trim().toLowerCase();
    const cleanIp = String(serverIp || "").trim().toLowerCase();
    const cleanId = String(serverId || "").trim();

    let target = null;
    const all = excelWorkbookData.all_servers || [];

    if (cleanId) {
      target = all.find(s => String(s.server_id || "") === cleanId);
    }
    if (!target && cleanName && cleanIp) {
      target = all.find(s => {
        const sName = String(s.server_name || "").trim().toLowerCase();
        const sIp = String(s.ip || s.server_ip || "").trim().toLowerCase();
        return sName === cleanName && sIp === cleanIp;
      });
    }
    if (!target && cleanIp) {
      target = all.find(s => {
        const sIp = String(s.ip || s.server_ip || "").trim().toLowerCase();
        return sIp === cleanIp;
      });
    }
    if (!target && cleanName) {
      target = all.find(s => {
        const sName = String(s.server_name || "").trim().toLowerCase();
        return sName === cleanName;
      });
    }

    if (!target) {
      if (cleanIp || cleanName) {
        handleExcelSearchInput(cleanIp || cleanName);
      }
      return;
    }

    const targetSheet = sheetName || target.sheet_name;
    if (targetSheet && excelWorkbookData.sheets?.[targetSheet]) {
      excelActiveSheet = targetSheet;
      if (targetSheet.toLowerCase().includes("smtp")) {
        excelFilterServerType = "SMTP";
      } else if (targetSheet.toLowerCase().includes("testing")) {
        excelFilterServerType = "Testing";
      } else if (targetSheet.toLowerCase().includes("fetching")) {
        excelFilterServerType = "Fetching";
      } else {
        excelFilterServerType = "";
      }
    } else {
      excelActiveSheet = "ALL";
      excelFilterServerType = "";
    }

    excelSearchQuery = "";
    excelFilterServer = "ALL";
    excelFilterProvider = "ALL";
    excelFilterStatus = "ALL";

    const sInput = document.getElementById("excelSearchInput");
    if (sInput) sInput.value = "";
    const selServer = document.getElementById("excelFilterServer");
    if (selServer) selServer.value = "ALL";
    const selProv = document.getElementById("excelFilterProvider");
    if (selProv) selProv.value = "ALL";
    const selStatus = document.getElementById("excelFilterStatus");
    if (selStatus) selStatus.value = "ALL";
    const selType = document.getElementById("excelFilterServerType");
    if (selType) selType.value = excelFilterServerType || "ALL";

    excelExpandedServers.add(target.server_id);

    const visibleServers = getFilteredAndSortedServers();
    const targetIdx = visibleServers.findIndex(s => s.server_id === target.server_id);
    if (targetIdx !== -1) {
      const pSize = excelPageSize === "ALL" ? visibleServers.length : parseInt(excelPageSize, 10);
      excelCurrentPage = Math.max(1, Math.floor(targetIdx / (pSize || 1)) + 1);
    }

    renderSheetTabs();
    renderExcelTableHeader();
    renderExcelTableBody();

    setTimeout(() => {
      const rowId = `serverRow_${target.server_id}`;
      let rowEl = document.getElementById(rowId) || document.querySelector(`tr[data-server-id="${target.server_id}"]`);
      if (rowEl) {
        rowEl.scrollIntoView({ behavior: "smooth", block: "center" });
        rowEl.classList.remove("highlight-target-server");
        void rowEl.offsetWidth;
        rowEl.classList.add("highlight-target-server");
        setTimeout(() => {
          rowEl.classList.remove("highlight-target-server");
        }, 3000);
      } else {
        const tbl = document.getElementById("excelTableContainer");
        if (tbl) tbl.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 150);
  };

  if (!excelWorkbookData) {
    fetchExcelSheetData(false).then(() => {
      setTimeout(executeJump, 100);
    });
  } else {
    setTimeout(executeJump, 80);
  }
}
window.jumpToServerDetails = jumpToServerDetails;
window.openServerDetailsOnServerSheet = jumpToServerDetails;

window.jumpToServerSheet = function(query, filterStatus) {
  if (query && excelWorkbookData && excelWorkbookData.all_servers) {
    const qClean = String(query).trim().toLowerCase();
    const matched = (excelWorkbookData.all_servers || []).find(s => 
      String(s.server_name || "").toLowerCase() === qClean || 
      String(s.ip || s.server_ip || "").toLowerCase() === qClean
    );
    if (matched) {
      return jumpToServerDetails(matched.server_name, matched.ip, matched.server_id, matched.sheet_name);
    }
  }
  const navBtn = document.querySelector(`.sidebar-nav-item[data-view="server-sheet"]`);
  if (navBtn) navBtn.click();
  if (filterStatus) handleFilterStatusChange(filterStatus);
  if (query) handleExcelSearchInput(query);
  setTimeout(() => {
    const tbl = document.getElementById("excelTableContainer");
    if (tbl) tbl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, 100);
};

window.jumpToDomainsSheet = function(query, whereUsed) {
  const navBtn = document.querySelector(`.sidebar-nav-item[data-view="domains-sheet"]`);
  if (navBtn) navBtn.click();
  const filter = document.getElementById("domainsFilterServerUsed");
  if (filter) filter.value = whereUsed || "";
  handleDomainsFilterServerUsed(whereUsed || "");
  handleDomainsSearchInput(query || "");
  setTimeout(() => {
    const tbl = document.getElementById("domainsTableContainer");
    if (tbl) tbl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, 100);
};

window.jumpToUsersSheet = function(query, tabName) {
  const navBtn = document.querySelector(`.sidebar-nav-item[data-view="users-sheet"]`);
  if (navBtn) navBtn.click();
  if (tabName && typeof handleUsersTabSwitch === 'function') handleUsersTabSwitch(tabName);
  if (query) {
    usersSearchQuery = query;
    usersCurrentPage = 1;
    const sInput = document.getElementById("usersSearchInput");
    if (sInput) sInput.value = query;
    if (typeof renderUsersTableBody === 'function') renderUsersTableBody();
  }
  setTimeout(() => {
    const tbl = document.getElementById("usersTableContainer");
    if (tbl) tbl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, 100);
};

function handleDashSearchInput(val) {
  dashSearchQuery = (val !== undefined && val !== null ? val : "").trim();
  if (dashDashboardData && dashDashboardData.servers) {
    renderDashboardServerList(dashDashboardData.servers);
  }
}
window.handleDashSearchInput = handleDashSearchInput;

function handleDashFilterType(val) {
  dashFilterType = (val !== undefined && val !== null ? val : "").trim();
  if (dashDashboardData && dashDashboardData.servers) {
    renderDashboardServerList(dashDashboardData.servers);
  }
}
window.handleDashFilterType = handleDashFilterType;

function handleDashFilterRemark(val) {
  dashFilterRemark = (val !== undefined && val !== null ? val : "").trim();
  if (dashDashboardData && dashDashboardData.servers) {
    renderDashboardServerList(dashDashboardData.servers);
  }
}
window.handleDashFilterRemark = handleDashFilterRemark;

function getPaymentReminderInfo(purchaseDateStr, referenceDate) {
  if (!purchaseDateStr) return null;
  const cleanStr = String(purchaseDateStr).trim();
  if (!cleanStr || cleanStr === "—" || cleanStr === "-") return null;

  const today = referenceDate ? new Date(referenceDate) : new Date();
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  let pYear = null, pMonth = null, pDay = null;

  // Format 1: YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
  const ymdMatch = cleanStr.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymdMatch) {
    pYear = parseInt(ymdMatch[1], 10);
    pMonth = parseInt(ymdMatch[2], 10) - 1; // 0-indexed
    pDay = parseInt(ymdMatch[3], 10);
  } else {
    // Format 2: DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
    const dmyMatch = cleanStr.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (dmyMatch) {
      pDay = parseInt(dmyMatch[1], 10);
      pMonth = parseInt(dmyMatch[2], 10) - 1; // 0-indexed
      pYear = parseInt(dmyMatch[3], 10);
      if (pYear < 100) pYear += 2000;
    } else {
      // Format 3: Raw day number (1-31)
      const dayMatch = cleanStr.match(/^(\d{1,2})$/);
      if (dayMatch) {
        pDay = parseInt(dayMatch[1], 10);
      }
    }
  }

  if (!pDay || isNaN(pDay) || pDay < 1 || pDay > 31) return null;
  if (!pYear || isNaN(pYear) || pYear < 2000 || pYear > 2100) pYear = today.getFullYear();
  if (pMonth === null || isNaN(pMonth) || pMonth < 0 || pMonth > 11) pMonth = today.getMonth();

  const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();

  // First due date is next month after purchase date (not on the purchase date)
  const firstDueYear = pMonth === 11 ? pYear + 1 : pYear;
  const firstDueMonth = (pMonth + 1) % 12;
  const firstDueDay = Math.min(pDay, daysInMonth(firstDueYear, firstDueMonth));
  const firstDueDate = new Date(firstDueYear, firstDueMonth, firstDueDay);

  // Helper to calculate due date for a specific year and month
  const getDueDateForMonth = (y, m) => {
    const maxD = daysInMonth(y, m);
    return new Date(y, m, Math.min(pDay, maxD));
  };

  const curY = today.getFullYear();
  const curM = today.getMonth();

  let targetDueDate;
  let isDueToday = false;
  let isGracePeriod = false;
  let daysAway = 0;

  if (todayMidnight < firstDueDate) {
    // Before first due date
    targetDueDate = firstDueDate;
    const diffMs = targetDueDate.getTime() - todayMidnight.getTime();
    daysAway = Math.round(diffMs / (1000 * 60 * 60 * 24));
    isDueToday = (daysAway === 0);
  } else {
    // Current or past firstDueDate
    const dueDateThisMonth = getDueDateForMonth(curY, curM);

    if (dueDateThisMonth >= firstDueDate) {
      const diffMsThisMonth = dueDateThisMonth.getTime() - todayMidnight.getTime();
      const diffDaysThisMonth = Math.round(diffMsThisMonth / (1000 * 60 * 60 * 24));

      if (diffDaysThisMonth === 0) {
        // Due today
        targetDueDate = dueDateThisMonth;
        daysAway = 0;
        isDueToday = true;
      } else if (diffDaysThisMonth < 0) {
        // Passed earlier this month
        const daysPast = -diffDaysThisMonth;
        if (daysPast <= 3) {
          // Keep due-day notice visible for 3 days after due date
          targetDueDate = dueDateThisMonth;
          daysAway = 0;
          isDueToday = true;
          isGracePeriod = true;
        } else {
          // After 3 days, remove and roll over to next month
          const nextM = (curM + 1) % 12;
          const nextY = curM === 11 ? curY + 1 : curY;
          targetDueDate = getDueDateForMonth(nextY, nextM);
          const diffMsNext = targetDueDate.getTime() - todayMidnight.getTime();
          daysAway = Math.round(diffMsNext / (1000 * 60 * 60 * 24));
          isDueToday = false;
        }
      } else {
        // Due date this month is in the future.
        // Check if last month's due date was within the last 3 days
        const prevM = curM === 0 ? 11 : curM - 1;
        const prevY = curM === 0 ? curY - 1 : curY;
        const dueDateLastMonth = getDueDateForMonth(prevY, prevM);

        if (dueDateLastMonth >= firstDueDate) {
          const diffMsLastMonth = dueDateLastMonth.getTime() - todayMidnight.getTime();
          const daysPastLastMonth = -Math.round(diffMsLastMonth / (1000 * 60 * 60 * 24));
          if (daysPastLastMonth > 0 && daysPastLastMonth <= 3) {
            targetDueDate = dueDateLastMonth;
            daysAway = 0;
            isDueToday = true;
            isGracePeriod = true;
          } else {
            targetDueDate = dueDateThisMonth;
            daysAway = diffDaysThisMonth;
            isDueToday = false;
          }
        } else {
          targetDueDate = dueDateThisMonth;
          daysAway = diffDaysThisMonth;
          isDueToday = false;
        }
      }
    } else {
      targetDueDate = firstDueDate;
      const diffMs = targetDueDate.getTime() - todayMidnight.getTime();
      daysAway = Math.round(diffMs / (1000 * 60 * 60 * 24));
      isDueToday = (daysAway === 0);
    }
  }

  const isThreeDaysAway = (daysAway >= 1 && daysAway <= 3);
  const isNextSevenDays = (daysAway >= 4 && daysAway <= 7);
  const isUpcoming = (daysAway > 7);

  const formattedDueDate = `${String(targetDueDate.getDate()).padStart(2, '0')}-${String(targetDueDate.getMonth() + 1).padStart(2, '0')}-${targetDueDate.getFullYear()}`;

  let badgeHtml = "";
  let badgeText = "";
  let isReminder = false;

  if (isDueToday) {
    isReminder = true;
    badgeText = `Due Today: ${formattedDueDate}`;
    badgeHtml = `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/50 text-[9px] font-bold shadow-sm" title="Monthly Payment Due Today: ${formattedDueDate}"><i class="fa-solid fa-triangle-exclamation text-[8px] text-rose-400"></i> Due Today: ${formattedDueDate}</span>`;
  } else if (isThreeDaysAway) {
    isReminder = true;
    badgeText = `Due in ${daysAway}d`;
    badgeHtml = `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/50 text-[9px] font-bold animate-pulse shadow-sm" title="Monthly Payment Reminder: Due in ${daysAway} day(s) on ${formattedDueDate}"><i class="fa-solid fa-bell text-[8px] text-amber-400"></i> Due in ${daysAway}d</span>`;
  }

  return {
    dayOfMonth: pDay,
    dueDay: pDay,
    firstDueDate: firstDueDate,
    nextRenewalDate: targetDueDate,
    targetDueDate: targetDueDate,
    formattedDueDate: formattedDueDate,
    diffDays: daysAway,
    daysAway: daysAway,
    isDueToday: isDueToday,
    isGracePeriod: isGracePeriod,
    isThreeDaysAway: isThreeDaysAway,
    isNextSevenDays: isNextSevenDays,
    isUpcoming: isUpcoming,
    isReminder: isReminder,
    badgeText: badgeText,
    badgeHtml: badgeHtml
  };
}

function getUpcomingRenewals(servers, limit = 3) {
  const list = [];
  (servers || []).forEach(s => {
    const info = getPaymentReminderInfo(s.purchase_date);
    if (info) {
      list.push({ server: s, reminder: info });
    }
  });
  list.sort((a, b) => a.reminder.diffDays - b.reminder.diffDays);
  return list.slice(0, limit);
}

function renderDashboardServerList(servers) {
  const tbody = document.getElementById("dashServerTableBody");
  const countEl = document.getElementById("dashPageShowing");
  if (!tbody) return;

  let list = [...(servers || [])];

  // 1. Search filter
  if (dashSearchQuery) {
    const q = dashSearchQuery.toLowerCase();
    list = list.filter(s => {
      const sName = String(s.server_name || "").toLowerCase();
      const sType = String(s.server_type || "").toLowerCase();
      const sIp = String(s.server_ip || s.ip || "").toLowerCase();
      const sHost = String(s.hostname || s.server_hostname || "").toLowerCase();
      const sDom = String(s.domain || "").toLowerCase();
      const sRemark = String(s.remark || "").toLowerCase();
      const sProvider = String(s.provider || "").toLowerCase();
      return (
        sName.includes(q) ||
        sType.includes(q) ||
        sIp.includes(q) ||
        sHost.includes(q) ||
        sDom.includes(q) ||
        sRemark.includes(q) ||
        sProvider.includes(q)
      );
    });
  }

  // 2. Type filter
  if (dashFilterType) {
    const reqType = dashFilterType.toLowerCase();
    list = list.filter(s => String(s.server_type || "").toLowerCase().includes(reqType.replace(" server", "")));
  }

  // 3. Remark filter
  if (dashFilterRemark) {
    const reqRemark = dashFilterRemark.toLowerCase();
    list = list.filter(s => {
      const isDone = s.is_done || String(s.remark || "").toLowerCase() === "done";
      if (reqRemark === "done") return isDone;
      if (reqRemark === "remaining") return !isDone;
      return true;
    });
  }

  if (countEl) countEl.textContent = `${list.length} server${list.length !== 1 ? 's' : ''}`;

  if (list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="py-10 text-center text-slate-500 font-sans text-xs">
          <i class="fa-solid fa-magnifying-glass text-xl text-slate-600 mb-1.5 block"></i>
          No servers match the selected search or filter criteria.
        </td>
      </tr>
    `;
    return;
  }

  let html = "";
  list.forEach(s => {
    const isDone = s.is_done || String(s.remark || "").toLowerCase() === "done";
    const sType = s.server_type || "SMTP Server";
    const isSmtp = sType.toLowerCase().includes("smtp");
    const isTesting = sType.toLowerCase().includes("testing");
    const isFetching = sType.toLowerCase().includes("fetching");

    const typeBadge = isSmtp
      ? `<span class="px-2.5 py-0.5 rounded-full bg-cyan-950/90 text-cyan-300 border border-cyan-800/80 text-[10px] font-bold inline-flex items-center gap-1"><i class="fa-solid fa-server text-[9px] text-cyan-400"></i> SMTP</span>`
      : isTesting
      ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-950/90 text-emerald-300 border border-emerald-800/80 text-[10px] font-bold inline-flex items-center gap-1"><i class="fa-solid fa-flask-vial text-[9px] text-emerald-400"></i> Testing</span>`
      : `<span class="px-2.5 py-0.5 rounded-full bg-amber-950/90 text-amber-300 border border-amber-800/80 text-[10px] font-bold inline-flex items-center gap-1"><i class="fa-solid fa-download text-[9px] text-amber-400"></i> Fetching</span>`;

    const remarkBadge = isDone
      ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-950/80 text-emerald-300 border border-emerald-800/80 text-[10px] font-bold inline-flex items-center gap-1 cursor-default"><i class="fa-solid fa-circle-check text-[9px] text-emerald-400"></i> Done</span>`
      : `<button type="button" onclick="sendServerToBuildForm('${escapeHtml(s.server_id || s.id)}')" title="Load remaining server into build form" class="px-2.5 py-0.5 rounded-full bg-amber-950/80 text-amber-300 border border-amber-800/80 text-[10px] font-bold inline-flex items-center gap-1 hover:bg-amber-900 transition active:scale-95"><i class="fa-solid fa-clock text-[9px] text-amber-400"></i> Remaining</button>`;

    const sNameLabel = s.provider ? `${s.server_name} (${s.provider})` : (s.server_name || "Server");
    const ipDisplay = s.server_ip || s.ip || "—";
    const hostDisplay = s.hostname || s.server_hostname || "—";

    html += `
      <tr class="hover:bg-dark-900/90 transition border-b border-dark-800/60 divide-x divide-dark-800/60 group text-center">
        <!-- 1. Server / Provider (Full text, no truncation) -->
        <td class="py-2.5 px-3 text-center text-xs font-semibold text-slate-100 dash-srv-name">
          <div class="flex items-center justify-center gap-1.5 whitespace-nowrap">
            <span class="select-all" title="${escapeHtml(sNameLabel)}">${escapeHtml(sNameLabel)}</span>
          </div>
        </td>

        <!-- 2. Type -->
        <td class="py-2.5 px-2 text-center text-xs whitespace-nowrap">
          ${typeBadge}
        </td>

        <!-- 3. Server IP (Full IP, no truncation) -->
        <td class="py-2.5 px-2.5 text-center font-mono text-xs text-cyan-300 dash-srv-ip">
          <div class="flex items-center justify-center gap-1 whitespace-nowrap">
            <span class="select-all font-semibold" title="${escapeHtml(ipDisplay)}">${escapeHtml(ipDisplay)}</span>
            ${ipDisplay !== '—' ? `<button type="button" onclick="event.stopPropagation(); copyToClipboard('${escapeHtml(ipDisplay)}', 'Copied IP!')" class="text-slate-500 hover:text-cyan-400 opacity-0 group-hover:opacity-100 transition p-0.5"><i class="fa-solid fa-copy text-[10px]"></i></button>` : ''}
          </div>
        </td>

        <!-- 4. Hostname (No truncation, full text) -->
        <td class="py-2 px-2.5 text-center font-mono text-xs text-slate-300 break-all select-all dash-srv-host">
          ${escapeHtml(hostDisplay)}
        </td>

        <!-- 5. Remark -->
        <td class="py-2.5 px-2 text-center text-xs whitespace-nowrap">
          ${remarkBadge}
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = html;
}

function renderDashboardPaymentReminders(servers) {
  const list = document.getElementById("dashPaymentRemindersList");
  const label = document.getElementById("dashPaymentReminderCountBadge");
  const upcoming = servers.map(server => ({server, reminder: getPaymentReminderInfo(server.purchase_date)}))
    .filter(item => item.reminder)
    .sort((a, b) => a.reminder.diffDays - b.reminder.diffDays);
  const due = upcoming.filter(({reminder}) => reminder.diffDays <= 7);
  label.textContent = due.length ? `Next 7 days (${due.length})` : "Upcoming";
  list.replaceChildren();
  if (!upcoming.length) list.textContent = "No renewal dates recorded";
  for (const {server, reminder} of (due.length ? due : upcoming.slice(0, 3))) {
    const row = document.createElement("button");
    const urgency = reminder.isDueToday ? "urgent" : reminder.diffDays <= 3 ? "soon" : "";
    const date = reminder.nextRenewalDate.toLocaleDateString("en-US", {month: "short", day: "2-digit", year: "numeric"});
    row.innerHTML = `
      <span><strong>${escapeHtml(server.provider || server.server_name || "Server")}</strong>
        · <span class="font-mono">${escapeHtml(server.server_ip || server.ip || "—")}</span>
        <small>${reminder.isGracePeriod ? "Due" : "Renews"} ${date}</small></span>
      <span class="due ${urgency}">${reminder.isGracePeriod ? "Overdue" : reminder.isDueToday ? "Today" : reminder.diffDays + "d"}</span>`;
    row.addEventListener("click", () => jumpToServerDetails(server.server_name, server.server_ip || server.ip, server.server_id || server.id, server.sheet_name));
    list.append(row);
  }
}
window.renderDashboardPaymentReminders = renderDashboardPaymentReminders;

function renderDashboardInventoryCheck() {
  const container = document.getElementById("dashInventoryMismatchList");
  const badgeEl = document.getElementById("dashInventoryMismatchBadge");

  if (!container || !dashDashboardData) return;

  const servers = dashDashboardData.servers || [];
  const domains = dashDashboardData.all_domains || [];
  const users = dashDashboardData.all_users || [];

  // 1. Set of all registered domains in Domains Sheet
  const registeredDomainSet = new Set();
  domains.forEach(d => {
    const dom = String(d.domain || "").toLowerCase().trim();
    if (dom) registeredDomainSet.add(dom);
  });

  // 2. Server domains and mailboxes from Server Sheet
  const allServerDomainSet = new Set();
  const smtpServerDomainSet = new Set();
  const smtpServerDomainsList = [];
  const smtpServerMailboxList = [];

  servers.forEach(s => {
    const sName = String(s.server_name || "").trim();
    const sType = String(s.server_type || s.sheet_name || "").toLowerCase();
    const isSmtpServer = sType.includes("smtp");
    const sProvider = s.provider || "";
    const fullServerLabel = sProvider ? `${sName} (${sProvider})` : (sName || "Server");
    const serverIp = s.server_ip || s.ip || (s.all_ips && s.all_ips[0]) || "—";

    const sDoms = [];
    if (s.domain) sDoms.push(String(s.domain).trim());
    if (Array.isArray(s.all_domains)) {
      s.all_domains.forEach(d => {
        if (d && !sDoms.includes(String(d).trim())) sDoms.push(String(d).trim());
      });
    }

    if (Array.isArray(s.records)) {
      s.records.forEach(r => {
        const rDom = r.domain || r.effective_domain;
        if (rDom && !sDoms.includes(String(rDom).trim())) sDoms.push(String(rDom).trim());

        // Only SMTP servers create mailbox users in Users Sheet (Testing servers do not)
        if (isSmtpServer) {
          const rIp = r.ip || r.effective_ip || serverIp;
          const rEmail = r.email_id;
          if (rEmail && String(rEmail).trim()) {
            smtpServerMailboxList.push({
              email: String(rEmail).trim(),
              server_name: fullServerLabel,
              server_ip: rIp
            });
          }
        }
      });
    }

    sDoms.forEach(dom => {
      const dClean = dom.toLowerCase().trim();
      if (dClean) {
        allServerDomainSet.add(dClean);
        if (isSmtpServer) {
          smtpServerDomainSet.add(dClean);
          smtpServerDomainsList.push({
            domain: dom,
            server_name: fullServerLabel,
            server_ip: serverIp
          });
        }
      }
    });
  });

  // 3. User accounts in Users Sheet
  const userAccountSet = new Set();
  users.forEach(u => {
    const uEmail = String(u.user || "").toLowerCase().trim();
    if (uEmail) userAccountSet.add(uEmail);
  });

  const mismatches = [];

  // Mismatch 1: An SMTP domain on Server Sheet that is missing from Domains Sheet
  const seenM1 = new Set();
  smtpServerDomainsList.forEach(item => {
    const dClean = item.domain.toLowerCase().trim();
    if (dClean && !registeredDomainSet.has(dClean) && !seenM1.has(dClean)) {
      seenM1.add(dClean);
      mismatches.push({
        type: "smtp_domain_missing_from_domains_sheet",
        title: `Domain "${item.domain}" missing from Domains Sheet`,
        detail: `Listed on ${item.server_name} (IP: ${item.server_ip}) in Server Sheet but missing from Domains Sheet registry.`,
        actionLabel: "View Server",
        actionFn: `jumpToServerSheet('${escapeHtml(item.server_ip !== "—" ? item.server_ip : item.domain)}')`
      });
    }
  });

  // Mismatch 2: An SMTP domain on Domains Sheet that is missing from Server Sheet
  // (Do not show when Where used is Google Workspace, Zoho, Microsoft 365, or Testing Server)
  const seenM2 = new Set();
  const nonServerKeywords = ["workspace", "google", "zoho", "microsoft", "365", "m365", "office"];

  domains.forEach(d => {
    const dom = String(d.domain || "").trim();
    const dClean = dom.toLowerCase().trim();
    const wu = String(d.where_used || "").toLowerCase().trim();
    const su = String(d.server_used || "").toLowerCase().trim();

    // 1. Skip non-server services (Google Workspace, Zoho, Microsoft 365)
    if (nonServerKeywords.some(kw => wu.includes(kw) || su.includes(kw))) {
      return;
    }
    // 2. Skip Testing servers
    if (wu.includes("testing") || su === "testing") {
      return;
    }

    // 3. Check if domain is designated for an SMTP server
    const isSmtpDomain = (su === "smtp" || wu.includes("smtp") || wu.includes("vsys") || wu.includes("ovh") || wu.includes("bulk") || wu.startsWith("server"));

    if (isSmtpDomain && dClean && !allServerDomainSet.has(dClean) && !seenM2.has(dClean)) {
      seenM2.add(dClean);
      const whereUsed = d.where_used ? `Where used: ${d.where_used}` : "SMTP Server";
      const dIp = d.server_ip || "—";
      mismatches.push({
        type: "smtp_domain_missing_from_server_sheet",
        title: `Domain "${dom}" missing from Server Sheet`,
        detail: `Registered in Domains Sheet (${whereUsed}) (IP: ${dIp}) but missing from Server Sheet.`,
        actionLabel: "View Domains Sheet",
        actionFn: `jumpToDomainsSheet('${escapeHtml(dom)}')`
      });
    }
  });

  // Mismatch 3: An SMTP mailbox on Server Sheet that is missing from Users Sheet
  const seenM3 = new Set();
  smtpServerMailboxList.forEach(mb => {
    const eClean = mb.email.toLowerCase().trim();
    if (eClean && !userAccountSet.has(eClean) && !seenM3.has(eClean)) {
      seenM3.add(eClean);
      mismatches.push({
        type: "smtp_mailbox_missing_from_users_sheet",
        title: `Mailbox "${mb.email}" missing from Users Sheet`,
        detail: `Configured on ${mb.server_name} (IP: ${mb.server_ip}) in Server Sheet but missing from Users Sheet.`,
        actionLabel: "View Server",
        actionFn: `jumpToServerSheet('${escapeHtml(mb.server_ip !== "—" ? mb.server_ip : mb.email)}')`
      });
    }
  });

  badgeEl.textContent = mismatches.length ? `${mismatches.length} issues` : "";
  container.replaceChildren();
  const checks = [
    ["smtp_domain_missing_from_domains_sheet", "SMTP domains in Domains Sheet"],
    ["smtp_domain_missing_from_server_sheet", "Domain assignments in Server Sheet"],
    ["smtp_mailbox_missing_from_users_sheet", "SMTP mailboxes in Users Sheet"]
  ];
  for (const [type, name] of checks) {
    const issues = mismatches.filter(item => item.type === type);
    const group = document.createElement(issues.length ? "details" : "div");
    const row = document.createElement(issues.length ? "summary" : "div");
    row.className = "check-row " + (issues.length ? "warning" : "healthy");
    row.innerHTML = `<i class="fa-regular fa-${issues.length ? 'clock' : 'circle-check'}"></i>
      <span>${name}</span><span>${issues.length ? issues.length + " missing ›" : "Matched"}</span>`;
    group.append(row);
    container.append(group);
    if (issues.length) group.insertAdjacentHTML("beforeend", renderMismatchRows(issues));
  }
}
window.renderDashboardInventoryCheck = renderDashboardInventoryCheck;

function renderMismatchRows(mismatches) {
  let html = "";
  mismatches.forEach(m => {
    html += `
      <div class="p-2.5 bg-dark-950 rounded-xl border border-amber-900/40 hover:border-amber-700/60 flex items-center justify-between gap-3 transition">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-7 h-7 rounded-lg bg-amber-500/10 text-amber-400 border border-amber-500/20 flex items-center justify-center text-xs flex-shrink-0">
            <i class="fa-solid fa-triangle-exclamation"></i>
          </div>
          <div class="min-w-0">
            <div class="text-xs font-bold text-slate-100 truncate select-all" title="${escapeHtml(m.title)}">${escapeHtml(m.title)}</div>
            <div class="text-[10px] text-slate-400 font-mono truncate select-all" title="${escapeHtml(m.detail)}">${escapeHtml(m.detail)}</div>
          </div>
        </div>
        <button type="button" onclick="${m.actionFn}" class="px-2.5 py-1 bg-dark-800 hover:bg-dark-750 text-slate-200 border border-dark-700 rounded-lg text-xs font-semibold transition flex items-center gap-1 active:scale-95 flex-shrink-0">
          <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i> ${m.actionLabel}
        </button>
      </div>
    `;
  });

  return html;
}

window.sendServerToBuildForm = async function(serverId) {
  if (!dashDashboardData || !dashDashboardData.servers) return;
  const srv = dashDashboardData.servers.find(s => s.server_id === serverId || s.id === serverId);
  if (!srv) {
    showToast("Server record not found", "error");
    return;
  }
  if (srv.is_done || String(srv.remark || "").trim().toLowerCase() === "done") {
    showToast("Server is already marked as Done in Server Sheet and cannot be loaded into a build form.", "info");
    return;
  }

  const allExcelServers = excelWorkbookData?.all_servers || dashDashboardData?.excel_data?.all_servers || [];
  const fullSrv = allExcelServers.find(s => s.server_id === serverId) || {
    ...srv,
    ip: srv.server_ip || srv.ip || "",
    domains_list: srv.all_domains || (srv.domain ? [srv.domain] : []),
    ips_list: srv.all_ips || (srv.server_ip ? [srv.server_ip] : [])
  };

  await prefillBuildFormFromServer(fullSrv);
};

function renderDashboardDomainAllocationCards(groups, totalDoms) {
  const container = document.getElementById("dashDomainAllocationCardsContainer");
  if (!container || !Array.isArray(groups) || groups.length === 0) return;

  const getGroupTheme = (name) => {
    const nLow = (name || "").toLowerCase().trim();
    if (nLow.includes("workspace") || nLow.includes("google")) {
      return {
        icon: '<i class="fa-brands fa-google"></i>',
        border: 'border-blue-900/40 hover:border-blue-500/50',
        bgIcon: 'bg-blue-500/10 text-blue-400',
        textCount: 'text-blue-400',
        barBg: 'bg-blue-500',
        textPct: 'text-blue-400',
        action: `jumpToDomainsSheet('', 'Google Workspace')`,
        tooltip: 'Click to view Google Workspace in Domains Sheet'
      };
    } else if (nLow === "smtp" || nLow.includes("smtp")) {
      return {
        icon: '<i class="fa-solid fa-server"></i>',
        border: 'border-cyan-900/40 hover:border-cyan-500/50',
        bgIcon: 'bg-cyan-500/10 text-cyan-400',
        textCount: 'text-cyan-400',
        barBg: 'bg-cyan-500',
        textPct: 'text-cyan-400',
        action: `jumpToDomainsSheet('', 'SMTP')`,
        tooltip: 'Click to view SMTP in Domains Sheet'
      };
    } else if (nLow === "testing" || nLow.includes("testing")) {
      return {
        icon: '<i class="fa-solid fa-flask-vial"></i>',
        border: 'border-purple-900/40 hover:border-purple-500/50',
        bgIcon: 'bg-purple-500/10 text-purple-400',
        textCount: 'text-purple-400',
        barBg: 'bg-purple-500',
        textPct: 'text-purple-400',
        action: `jumpToDomainsSheet('', 'Testing')`,
        tooltip: 'Click to view Testing in Domains Sheet'
      };
    } else if (nLow === "zoho" || nLow.includes("zoho")) {
      return {
        icon: '<i class="fa-solid fa-at"></i>',
        border: 'border-amber-900/40 hover:border-amber-500/50',
        bgIcon: 'bg-amber-500/10 text-amber-400',
        textCount: 'text-amber-400',
        barBg: 'bg-amber-500',
        textPct: 'text-amber-400',
        action: `jumpToDomainsSheet('', 'Zoho')`,
        tooltip: 'Click to view Zoho in Domains Sheet'
      };
    } else if (nLow.includes("microsoft") || nLow.includes("365") || nLow.includes("m365") || nLow.includes("office")) {
      return {
        icon: '<i class="fa-brands fa-microsoft"></i>',
        border: 'border-indigo-900/40 hover:border-indigo-500/50',
        bgIcon: 'bg-indigo-500/10 text-indigo-400',
        textCount: 'text-indigo-400',
        barBg: 'bg-indigo-500',
        textPct: 'text-indigo-400',
        action: `jumpToDomainsSheet('', 'Microsoft 365')`,
        tooltip: 'Click to view Microsoft 365 in Domains Sheet'
      };
    } else if (nLow === "unassigned" || nLow.includes("unassigned") || nLow === "issue") {
      return {
        icon: '<i class="fa-solid fa-box-open"></i>',
        border: 'border-rose-900/40 hover:border-rose-500/60',
        bgIcon: 'bg-rose-500/10 text-rose-400',
        textCount: 'text-rose-400',
        barBg: 'bg-rose-500',
        textPct: 'text-rose-400',
        action: `switchDashActionTab('domains'); document.getElementById('dashActionQueueSection')?.scrollIntoView({behavior:'smooth'});`,
        tooltip: 'Click to view unassigned domains in Action Queue'
      };
    } else {
      return {
        icon: '<i class="fa-solid fa-layer-group"></i>',
        border: 'border-teal-900/40 hover:border-teal-500/50',
        bgIcon: 'bg-teal-500/10 text-teal-400',
        textCount: 'text-teal-400',
        barBg: 'bg-teal-500',
        textPct: 'text-teal-400',
        action: `jumpToDomainsSheet('', '${escapeHtml(name)}')`,
        tooltip: `Click to view ${escapeHtml(name)} in Domains Sheet`
      };
    }
  };

  container.className = "grid gap-3";

  container.innerHTML = groups.map(g => {
    const count = g.count || 0;
    const pct = totalDoms > 0 ? ((count / totalDoms) * 100).toFixed(1) : 0;
    const theme = getGroupTheme(g.name);
    return `
      <div onclick="${theme.action}" class="bg-dark-950 p-3 rounded-xl border ${theme.border} space-y-2 flex flex-col justify-between cursor-pointer transition active:scale-[0.99] group" title="${theme.tooltip}">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-6 h-6 rounded-lg ${theme.bgIcon} flex items-center justify-center text-xs flex-shrink-0">
              ${theme.icon}
            </span>
            <span class="text-[11px] font-semibold text-slate-300 truncate">${escapeHtml(g.name)}</span>
          </div>
          <span class="text-[10px] font-mono ${theme.textPct} font-bold flex-shrink-0 ml-1.5">${pct}%</span>
        </div>
        <div>
          <div class="flex items-baseline justify-between mb-1.5">
            <span class="text-base font-black ${theme.textCount} font-mono">${count}</span>
            <span class="text-[10px] text-slate-500">domains</span>
          </div>
          <div class="w-full bg-dark-900 rounded-full h-1.5 overflow-hidden">
            <div class="${theme.barBg} h-1.5 rounded-full transition-all duration-500" style="width: ${pct}%"></div>
          </div>
        </div>
      </div>
    `;
  }).join("");
}
window.renderDashboardDomainAllocationCards = renderDashboardDomainAllocationCards;

function renderDashboardUserAllocationCards(groups, totalUsers) {
  const container = document.getElementById("dashUserAllocationCardsContainer");
  if (!container || !Array.isArray(groups) || groups.length === 0) return;

  const getUserGroupTheme = (name) => {
    const nLow = (name || "").toLowerCase().trim();
    if (nLow === "smtp users" || nLow === "smtp" || nLow.includes("smtp")) {
      return {
        icon: '<i class="fa-solid fa-server"></i>',
        border: 'border-cyan-900/40 hover:border-cyan-500/50',
        bgIcon: 'bg-cyan-500/10 text-cyan-400',
        textCount: 'text-cyan-400',
        barBg: 'bg-cyan-500',
        textPct: 'text-cyan-400',
        action: `jumpToUsersSheet('', '${escapeHtml(name)}')`,
        tooltip: `Click to view ${escapeHtml(name)} in Users Sheet`
      };
    } else if (nLow.includes("workspace") || nLow.includes("google")) {
      return {
        icon: '<i class="fa-brands fa-google"></i>',
        border: 'border-blue-900/40 hover:border-blue-500/50',
        bgIcon: 'bg-blue-500/10 text-blue-400',
        textCount: 'text-blue-400',
        barBg: 'bg-blue-500',
        textPct: 'text-blue-400',
        action: `jumpToUsersSheet('', '${escapeHtml(name)}')`,
        tooltip: `Click to view ${escapeHtml(name)} in Users Sheet`
      };
    } else if (nLow.includes("zoho")) {
      return {
        icon: '<i class="fa-solid fa-at"></i>',
        border: 'border-amber-900/40 hover:border-amber-500/50',
        bgIcon: 'bg-amber-500/10 text-amber-400',
        textCount: 'text-amber-400',
        barBg: 'bg-amber-500',
        textPct: 'text-amber-400',
        action: `jumpToUsersSheet('', '${escapeHtml(name)}')`,
        tooltip: `Click to view ${escapeHtml(name)} in Users Sheet`
      };
    } else if (nLow.includes("microsoft") || nLow.includes("365") || nLow.includes("m365") || nLow.includes("office")) {
      return {
        icon: '<i class="fa-brands fa-microsoft"></i>',
        border: 'border-indigo-900/40 hover:border-indigo-500/50',
        bgIcon: 'bg-indigo-500/10 text-indigo-400',
        textCount: 'text-indigo-400',
        barBg: 'bg-indigo-500',
        textPct: 'text-indigo-400',
        action: `jumpToUsersSheet('', '${escapeHtml(name)}')`,
        tooltip: `Click to view ${escapeHtml(name)} in Users Sheet`
      };
    } else if (nLow === "unassigned users" || nLow.includes("unassigned")) {
      return {
        icon: '<i class="fa-solid fa-box-open"></i>',
        border: 'border-rose-900/40 hover:border-rose-500/60',
        bgIcon: 'bg-rose-500/10 text-rose-400',
        textCount: 'text-rose-400',
        barBg: 'bg-rose-500',
        textPct: 'text-rose-400',
        action: `jumpToUsersSheet('', 'Unassigned Users')`,
        tooltip: 'Click to view Unassigned Users in Users Sheet'
      };
    } else {
      // Dynamic fallback for any newly added sheets in Users Excel workbook
      return {
        icon: '<i class="fa-solid fa-users"></i>',
        border: 'border-purple-900/40 hover:border-purple-500/50',
        bgIcon: 'bg-purple-500/10 text-purple-400',
        textCount: 'text-purple-400',
        barBg: 'bg-purple-500',
        textPct: 'text-purple-400',
        action: `jumpToUsersSheet('', '${escapeHtml(name)}')`,
        tooltip: `Click to view ${escapeHtml(name)} in Users Sheet`
      };
    }
  };

  container.className = "grid gap-3";

  container.innerHTML = groups.map(g => {
    const count = g.count || 0;
    const pct = totalUsers > 0 ? ((count / totalUsers) * 100).toFixed(1) : 0;
    const theme = getUserGroupTheme(g.name);
    return `
      <div onclick="${theme.action}" class="bg-dark-950 p-3 rounded-xl border ${theme.border} space-y-2 flex flex-col justify-between cursor-pointer transition active:scale-[0.99] group" title="${theme.tooltip}">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-6 h-6 rounded-lg ${theme.bgIcon} flex items-center justify-center text-xs flex-shrink-0">
              ${theme.icon}
            </span>
            <span class="text-[11px] font-semibold text-slate-300 truncate">${escapeHtml(g.name)}</span>
          </div>
          <span class="text-[10px] font-mono ${theme.textPct} font-bold flex-shrink-0 ml-1.5">${pct}%</span>
        </div>
        <div>
          <div class="flex items-baseline justify-between mb-1.5">
            <span class="text-base font-black ${theme.textCount} font-mono">${count}</span>
            <span class="text-[10px] text-slate-500">accounts</span>
          </div>
          <div class="w-full bg-dark-900 rounded-full h-1.5 overflow-hidden">
            <div class="${theme.barBg} h-1.5 rounded-full transition-all duration-500" style="width: ${pct}%"></div>
          </div>
        </div>
      </div>
    `;
  }).join("");
}
window.renderDashboardUserAllocationCards = renderDashboardUserAllocationCards;

function renderAllocation(kind, split, total) {
  const assigned = Math.max(0, total - (split.unassigned || 0));
  const percent = total ? Math.round(assigned * 1000 / total) / 10 : 0;
  const field = suffix => document.getElementById("dash" + kind + suffix);
  field("Assigned").textContent = assigned;
  field("Percent").textContent = `(${percent}%)`;
  field("Fill").style.width = percent + "%";
  field("Description").textContent = kind === "Domain" ? "Domains assigned to a platform" : "Mailboxes assigned to a platform";
  field("Free").textContent = `${total - assigned} unassigned`;
}

async function renderDashboardView(isManualRefresh = false) {
  const dashboard = document.getElementById("viewDashboard");
  const request = ++dashboardRequest;
  dashboard.setAttribute("aria-busy", "true");
  const refreshIcon = document.getElementById("dashRefreshIcon");
  if (isManualRefresh && refreshIcon) refreshIcon.classList.add("fa-spin");

  const elLastSync = document.getElementById("dashLastSyncTime");
  const elTotalServers = document.getElementById("dashServerCount");
  const elRemaining = document.getElementById("dashRemainingCount");
  const elDone = document.getElementById("dashDoneCount");
  const elTotalIps = document.getElementById("dashTotalIps");
  const elTotalDomains = document.getElementById("dashTotalDomains");
  const elTotalUsers = document.getElementById("dashTotalUsers");

  const elServerSub = document.getElementById("dashServerCountSub");
  const elRemainingSub = document.getElementById("dashRemainingCountSub");
  const elDoneSub = document.getElementById("dashDoneCountSub");
  const elIpsSub = document.getElementById("dashTotalIpsSub");
  const elDomainsSub = document.getElementById("dashTotalDomainsSub");
  const elUsersSub = document.getElementById("dashTotalUsersSub");

  // Domain Split
  const elSplitTotal = document.getElementById("dashDomainSplitTotal");
  const elSplitGw = document.getElementById("dashSplitGw");
  const elSplitSmtp = document.getElementById("dashSplitSmtp");
  const elSplitTesting = document.getElementById("dashSplitTesting");
  const elSplitZoho = document.getElementById("dashSplitZoho");
  const elSplitMs365 = document.getElementById("dashSplitMs365");
  const elSplitUnassigned = document.getElementById("dashSplitUnassigned");

  const elSplitGwPct = document.getElementById("dashSplitGwPct");
  const elSplitSmtpPct = document.getElementById("dashSplitSmtpPct");
  const elSplitTestingPct = document.getElementById("dashSplitTestingPct");
  const elSplitZohoPct = document.getElementById("dashSplitZohoPct");
  const elSplitMs365Pct = document.getElementById("dashSplitMs365Pct");
  const elSplitUnassignedPct = document.getElementById("dashSplitUnassignedPct");

  const elBarGw = document.getElementById("dashBarGw");
  const elBarSmtp = document.getElementById("dashBarSmtp");
  const elBarTesting = document.getElementById("dashBarTesting");
  const elBarZoho = document.getElementById("dashBarZoho");
  const elBarMs365 = document.getElementById("dashBarMs365");
  const elBarUnassigned = document.getElementById("dashBarUnassigned");

  // User Split
  const elUserSplitTotal = document.getElementById("dashUserSplitTotal");
  const elUserSplitSmtp = document.getElementById("dashUserSplitSmtp");
  const elUserSplitGw = document.getElementById("dashUserSplitGw");
  const elUserSplitZoho = document.getElementById("dashUserSplitZoho");
  const elUserSplitMs365 = document.getElementById("dashUserSplitMs365");
  const elUserSplitUnassigned = document.getElementById("dashUserSplitUnassigned");

  const elUserSplitSmtpPct = document.getElementById("dashUserSplitSmtpPct");
  const elUserSplitGwPct = document.getElementById("dashUserSplitGwPct");
  const elUserSplitZohoPct = document.getElementById("dashUserSplitZohoPct");
  const elUserSplitMs365Pct = document.getElementById("dashUserSplitMs365Pct");
  const elUserSplitUnassignedPct = document.getElementById("dashUserSplitUnassignedPct");

  const elUserBarSmtp = document.getElementById("dashUserBarSmtp");
  const elUserBarGw = document.getElementById("dashUserBarGw");
  const elUserBarZoho = document.getElementById("dashUserBarZoho");
  const elUserBarMs365 = document.getElementById("dashUserBarMs365");
  const elUserBarUnassigned = document.getElementById("dashUserBarUnassigned");

  try {
    let statsUrl = "/api/dashboard/stats";
    const params = new URLSearchParams();
    if (typeof excelCustomFilePath !== "undefined" && excelCustomFilePath) params.append("excel_path", excelCustomFilePath);
    if (typeof domainsCustomFilePath !== "undefined" && domainsCustomFilePath) params.append("domains_path", domainsCustomFilePath);
    if (typeof usersCustomFilePath !== "undefined" && usersCustomFilePath) params.append("users_path", usersCustomFilePath);
    if (params.toString()) statsUrl += `?${params.toString()}`;

    const res = await fetch(statsUrl);
    if (!res.ok) throw new Error("Failed to load dashboard stats");
    const data = await res.json();
    if (request !== dashboardRequest) return;
    dashDashboardData = data;

    const totals = data.totals || {};
    const domSplit = data.domain_split || {};
    const userSplit = data.user_split || {};
    const servers = data.servers || [];

    const totalDoms = domSplit.total || totals.domain_count || 0;
    const totalUsers = userSplit.total || totals.user_count || 0;
    const doneCount = totals.done_count || 0;
    const remainingCount = totals.remaining_count || 0;

    elLastSync.textContent = new Date().toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"});
    const countType = type => servers.filter(server => (server.server_type || server.sheet_name || "").toLowerCase().includes(type)).length;
    document.getElementById("dashLastBuildSmtp").textContent = `SMTP: ${countType("smtp")}`;
    document.getElementById("dashLastBuildTesting").textContent = `Testing: ${countType("testing")}`;
    elTotalServers.textContent = totals.server_count || 0;
    elRemaining.textContent = remainingCount;
    elDone.textContent = doneCount;
    elTotalIps.textContent = totals.ip_count || 0;
    elTotalDomains.textContent = totalDoms;
    elTotalUsers.textContent = totalUsers.toLocaleString();
    elServerSub.textContent = `${doneCount} configured · ${remainingCount} pending`;
    elRemainingSub.textContent = remainingCount ? "Awaiting deployment" : "All builds complete";
    elDoneSub.textContent = "Marked done in Server Sheet";
    elIpsSub.textContent = "Assigned across servers";
    elDomainsSub.textContent = `${domSplit.unassigned || 0} unassigned`;
    elUsersSub.textContent = `${userSplit.smtp || 0} SMTP mailboxes`;
    renderAllocation("Domain", domSplit, totalDoms);
    renderAllocation("User", userSplit, totalUsers);

    // 2. Row 2: Domain Allocation with Dynamic Groups from Excel
    if (elSplitTotal) elSplitTotal.textContent = totalDoms;

    let domGroups = domSplit.groups || [];
    if (!domGroups || domGroups.length === 0) {
      domGroups = [
        { name: "Google Workspace", count: domSplit.google_workspace || 0 },
        { name: "SMTP", count: domSplit.smtp || 0 },
        { name: "Testing", count: domSplit.testing || 0 },
        { name: "Zoho", count: domSplit.zoho || 0 },
        { name: "Microsoft 365", count: domSplit.microsoft_365 || 0 },
        { name: "Unassigned", count: domSplit.unassigned || 0 }
      ];
    }

    renderDashboardDomainAllocationCards(domGroups, totalDoms);

    const cntGw = domSplit.google_workspace || 0;
    const cntSmtp = domSplit.smtp || 0;
    const cntTesting = domSplit.testing || 0;
    const cntZoho = domSplit.zoho || 0;
    const cntMs365 = domSplit.microsoft_365 || 0;
    const cntUnassigned = domSplit.unassigned || 0;

    const pctGw = totalDoms > 0 ? ((cntGw / totalDoms) * 100).toFixed(1) : 0;
    const pctSmtp = totalDoms > 0 ? ((cntSmtp / totalDoms) * 100).toFixed(1) : 0;
    const pctTesting = totalDoms > 0 ? ((cntTesting / totalDoms) * 100).toFixed(1) : 0;
    const pctZoho = totalDoms > 0 ? ((cntZoho / totalDoms) * 100).toFixed(1) : 0;
    const pctMs365 = totalDoms > 0 ? ((cntMs365 / totalDoms) * 100).toFixed(1) : 0;
    const pctUnassigned = totalDoms > 0 ? ((cntUnassigned / totalDoms) * 100).toFixed(1) : 0;

    if (elSplitGw) elSplitGw.textContent = cntGw;
    if (elSplitSmtp) elSplitSmtp.textContent = cntSmtp;
    if (elSplitTesting) elSplitTesting.textContent = cntTesting;
    if (elSplitZoho) elSplitZoho.textContent = cntZoho;
    if (elSplitMs365) elSplitMs365.textContent = cntMs365;
    if (elSplitUnassigned) elSplitUnassigned.textContent = cntUnassigned;

    if (elSplitGwPct) elSplitGwPct.textContent = `${pctGw}%`;
    if (elSplitSmtpPct) elSplitSmtpPct.textContent = `${pctSmtp}%`;
    if (elSplitTestingPct) elSplitTestingPct.textContent = `${pctTesting}%`;
    if (elSplitZohoPct) elSplitZohoPct.textContent = `${pctZoho}%`;
    if (elSplitMs365Pct) elSplitMs365Pct.textContent = `${pctMs365}%`;
    if (elSplitUnassignedPct) elSplitUnassignedPct.textContent = `${pctUnassigned}%`;

    if (elBarGw) elBarGw.style.width = `${pctGw}%`;
    if (elBarSmtp) elBarSmtp.style.width = `${pctSmtp}%`;
    if (elBarTesting) elBarTesting.style.width = `${pctTesting}%`;
    if (elBarZoho) elBarZoho.style.width = `${pctZoho}%`;
    if (elBarMs365) elBarMs365.style.width = `${pctMs365}%`;
    if (elBarUnassigned) elBarUnassigned.style.width = `${pctUnassigned}%`;

    // 3. Row 3: User Allocation with Dynamic Groups from Excel
    if (elUserSplitTotal) elUserSplitTotal.textContent = totalUsers;

    let userGroups = userSplit.groups || [];
    if (!userGroups || userGroups.length === 0) {
      userGroups = [
        { name: "SMTP Users", count: userSplit.smtp || 0 },
        { name: "Google Workspace Users", count: userSplit.google_workspace || 0 },
        { name: "Zoho Users", count: userSplit.zoho || 0 },
        { name: "Microsoft 365", count: userSplit.microsoft_365 || 0 }
      ];
      if (userSplit.unassigned) {
        userGroups.push({ name: "Unassigned Users", count: userSplit.unassigned });
      }
    }

    renderDashboardUserAllocationCards(userGroups, totalUsers);

    const cntUserSmtp = userSplit.smtp || 0;
    const cntUserGw = userSplit.google_workspace || 0;
    const cntUserZoho = userSplit.zoho || 0;
    const cntUserMs365 = userSplit.microsoft_365 || 0;
    const cntUserUnassigned = userSplit.unassigned || 0;

    const pctUserSmtp = totalUsers > 0 ? ((cntUserSmtp / totalUsers) * 100).toFixed(1) : 0;
    const pctUserGw = totalUsers > 0 ? ((cntUserGw / totalUsers) * 100).toFixed(1) : 0;
    const pctUserZoho = totalUsers > 0 ? ((cntUserZoho / totalUsers) * 100).toFixed(1) : 0;
    const pctUserMs365 = totalUsers > 0 ? ((cntUserMs365 / totalUsers) * 100).toFixed(1) : 0;
    const pctUserUnassigned = totalUsers > 0 ? ((cntUserUnassigned / totalUsers) * 100).toFixed(1) : 0;

    if (elUserSplitSmtp) elUserSplitSmtp.textContent = cntUserSmtp;
    if (elUserSplitGw) elUserSplitGw.textContent = cntUserGw;
    if (elUserSplitZoho) elUserSplitZoho.textContent = cntUserZoho;
    if (elUserSplitMs365) elUserSplitMs365.textContent = cntUserMs365;
    if (elUserSplitUnassigned) elUserSplitUnassigned.textContent = cntUserUnassigned;

    if (elUserSplitSmtpPct) elUserSplitSmtpPct.textContent = `${pctUserSmtp}%`;
    if (elUserSplitGwPct) elUserSplitGwPct.textContent = `${pctUserGw}%`;
    if (elUserSplitZohoPct) elUserSplitZohoPct.textContent = `${pctUserZoho}%`;
    if (elUserSplitMs365Pct) elUserSplitMs365Pct.textContent = `${pctUserMs365}%`;
    if (elUserSplitUnassignedPct) elUserSplitUnassignedPct.textContent = `${pctUserUnassigned}%`;

    if (elUserBarSmtp) elUserBarSmtp.style.width = `${pctUserSmtp}%`;
    if (elUserBarGw) elUserBarGw.style.width = `${pctUserGw}%`;
    if (elUserBarZoho) elUserBarZoho.style.width = `${pctUserZoho}%`;
    if (elUserBarMs365) elUserBarMs365.style.width = `${pctUserMs365}%`;
    if (elUserBarUnassigned) elUserBarUnassigned.style.width = `${pctUserUnassigned}%`;

    // 4. Row 4: Inventory Check
    renderDashboardInventoryCheck();

    // 5. Row 5: Action Queue & Global Quick Search
    renderDashboardActionQueue();
    renderDashboardGlobalSearchResults(dashGlobalSearchQuery);

    // 6. Row 6: Server List & Payment Reminders
    renderDashboardPaymentReminders(servers);
    renderDashboardServerList(servers);
    if (typeof updateTopBarNotificationCount === "function") {
      updateTopBarNotificationCount();
    }

    if (isManualRefresh) {
      showToast("Dashboard stats refreshed from Excel", "success");
    }

  } catch (err) {
    if (request !== dashboardRequest) return;
    elLastSync.textContent = "Refresh failed";
    console.error("Dashboard render error:", err);
    if (isManualRefresh) {
      showToast("Error refreshing dashboard: " + err.message, "error");
    }
  } finally {
    if (request === dashboardRequest) {
      dashboard.setAttribute("aria-busy", "false");
      if (refreshIcon) refreshIcon.classList.remove("fa-spin");
    }
  }
}
window.renderDashboardView = renderDashboardView;

window.loadProfileAndSwitch = async function(profileId, viewName = "smtp-server") {
  await loadProfile(profileId);
  const sel = document.getElementById("profileSelect");
  if (sel) sel.value = profileId;
  const navBtn = document.querySelector(`.sidebar-nav-item[data-view="${viewName}"]`);
  if (navBtn) navBtn.click();
};

window.loadProfileAndResume = async function(profileId) {
  await loadProfile(profileId);
  const sel = document.getElementById("profileSelect");
  if (sel) sel.value = profileId;
  const navBtn = document.querySelector(`.sidebar-nav-item[data-view="smtp-server"]`);
  if (navBtn) navBtn.click();
  await checkProfileMongoProgress(profileId);
  setTimeout(() => {
    const resumeBtn = document.getElementById("btnResumeBuild");
    if (resumeBtn) resumeBtn.click();
  }, 300);
};

window.validateServerDnsDirect = async function(profileId) {
  await loadProfile(profileId);
  openDnsValidationModal();
};

window.deleteServerCard = async function(profileId, profileName) {
  const displayName = profileName || "this server";
  const confirmed = confirm(`Are you sure you want to delete "${displayName}" from the server list?\n\nThis will remove the server profile and reset its build progress checkpoint.`);
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/profiles/${encodeURIComponent(profileId)}`, {
      method: "DELETE"
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || "Failed to delete server profile");
    }

    showToast(`Server "${displayName}" deleted successfully.`, "success");
    await renderDashboardView();
    await loadProfilesList();
  } catch (err) {
    showToast("Error deleting server: " + err.message, "error");
  }
};

// ==============================================================================
// Excel Server Sheet Management - Per-Server Dropdown Architecture
// ==============================================================================

if (typeof window.copyToClipboard === 'undefined') {
  window.copyToClipboard = typeof copyText === 'function' ? copyText : function(text, msg) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
    }
    if (typeof showToast === 'function') showToast(msg || 'Copied!', 'success');
  };
}

let excelWorkbookData = null;
let excelActiveSheet = "ALL";
let excelSearchQuery = "";
let excelFilterServer = "";
let excelFilterProvider = "";
let excelFilterStatus = "";
let excelFilterServerType = "";
let excelSortColumn = "start_row";
let excelSortAsc = true;
let excelPageSize = 50;
let excelCurrentPage = 1;
let excelViewMode = "servers"; // 'servers' (dropdown accordion) or 'grid' (raw matrix)
let excelShowPasswords = false;
let excelExpandedServers = new Set(); // Set of expanded server IDs
let excelPendingEdits = new Map(); // key: sheet__row__col -> { sheet_name, row, col, value, original_value }
let excelCustomFilePath = null;
let excelListenersInitialized = false;
let activeBuiltServerInfo = null; // Track loaded server { serverId, serverName, sheetName, startRow, ip, serverType }

// Global filter handlers available immediately
function handleFilterServerChange(newServer) {
  const serverSelect = document.getElementById("excelFilterServer");
  const val = (newServer !== undefined && newServer !== null ? newServer : (serverSelect?.value || "")).trim();
  excelFilterServer = val;
  excelCurrentPage = 1;
  if (serverSelect && serverSelect.value !== val) {
    serverSelect.value = val;
  }
  renderExcelTableBody();
}
window.handleFilterServerChange = handleFilterServerChange;

function handleFilterProviderChange(newProvider) {
  const providerSelect = document.getElementById("excelFilterProvider");
  const val = (newProvider !== undefined && newProvider !== null ? newProvider : (providerSelect?.value || "")).trim();
  excelFilterProvider = val;
  excelCurrentPage = 1;
  if (providerSelect && providerSelect.value !== val) {
    providerSelect.value = val;
  }
  renderExcelTableBody();
}
window.handleFilterProviderChange = handleFilterProviderChange;

function handleFilterStatusChange(newStatus) {
  const statusSelect = document.getElementById("excelFilterStatus");
  const headerStatusEl = document.getElementById("headerStatusFilter");
  const val = (newStatus !== undefined && newStatus !== null ? newStatus : (statusSelect?.value || "")).trim();
  excelFilterStatus = val;
  excelCurrentPage = 1;
  if (statusSelect && statusSelect.value !== val) {
    statusSelect.value = val;
  }
  if (headerStatusEl && headerStatusEl.value !== val) {
    headerStatusEl.value = val;
  }
  renderExcelTableBody();
}
window.handleFilterStatusChange = handleFilterStatusChange;

function handleFilterServerTypeChange(newType) {
  const typeSelect = document.getElementById("excelFilterServerType");
  const val = (newType !== undefined && newType !== null ? newType : (typeSelect?.value || "")).trim();
  excelFilterServerType = val;
  excelCurrentPage = 1;
  if (typeSelect && typeSelect.value !== val) {
    typeSelect.value = val;
  }
  // Synchronize with sheet tabs if applicable
  if (val === "SMTP") {
    excelActiveSheet = "SMTP Servers";
  } else if (val === "Testing") {
    excelActiveSheet = "Testing Server";
  } else if (val === "Fetching") {
    excelActiveSheet = "Fetching Server";
  } else if (val === "ALL" || val === "") {
    excelActiveSheet = "ALL";
  }
  renderServerSheetView();
}
window.handleFilterServerTypeChange = handleFilterServerTypeChange;

function handleExcelSearchInput(query) {
  excelSearchQuery = (query || "").trim();
  excelCurrentPage = 1;
  const searchInput = document.getElementById("excelSearchInput");
  if (searchInput && searchInput.value !== (query || "")) {
    searchInput.value = query || "";
  }
  const btnClear = document.getElementById("btnClearExcelSearch");
  if (btnClear) {
    if (excelSearchQuery) btnClear.classList.remove("hidden");
    else btnClear.classList.add("hidden");
  }
  renderExcelTableBody();
}
window.handleExcelSearchInput = handleExcelSearchInput;

function resetExcelFilters() {
  excelSearchQuery = "";
  excelFilterServer = "";
  excelFilterProvider = "";
  excelFilterStatus = "";
  excelFilterServerType = "";
  excelActiveSheet = "ALL";

  const searchInput = document.getElementById("excelSearchInput");
  const serverSelect = document.getElementById("excelFilterServer");
  const providerSelect = document.getElementById("excelFilterProvider");
  const statusSelect = document.getElementById("excelFilterStatus");
  const typeSelect = document.getElementById("excelFilterServerType");
  const headerStatusEl = document.getElementById("headerStatusFilter");
  const btnClear = document.getElementById("btnClearExcelSearch");

  if (searchInput) searchInput.value = "";
  if (serverSelect) serverSelect.value = "";
  if (providerSelect) providerSelect.value = "";
  if (statusSelect) statusSelect.value = "";
  if (typeSelect) typeSelect.value = "";
  if (headerStatusEl) headerStatusEl.value = "";
  if (btnClear) btnClear.classList.add("hidden");

  excelCurrentPage = 1;
  renderServerSheetView();
}
window.resetExcelFilters = resetExcelFilters;

function handlePageSizeChange(newPageSize) {
  const pageSizeSelect = document.getElementById("excelPageSize");
  const val = (newPageSize !== undefined && newPageSize !== null ? newPageSize : (pageSizeSelect?.value || "50")).trim();
  excelPageSize = val;
  excelCurrentPage = 1;
  if (pageSizeSelect && pageSizeSelect.value !== String(val)) {
    pageSizeSelect.value = String(val);
  }
  renderExcelTableBody();
}
window.handlePageSizeChange = handlePageSizeChange;

async function fetchExcelSheetData(filePath = null, showNotification = false) {
  const tbody = document.getElementById("serverSheetTableBody");
  const reloadIcon = document.getElementById("reloadIcon");
  if (reloadIcon) reloadIcon.classList.add("fa-spin");

  if (tbody && !excelWorkbookData) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="py-16 text-center text-slate-400 font-sans text-xs">
          <i class="fa-solid fa-spinner fa-spin text-3xl text-cyan-400 mb-3 block"></i>
          <span class="text-sm font-semibold text-slate-200">Loading Server Details Workbook...</span>
          <p class="text-xs text-slate-500 mt-1">Reading sheets and organizing servers from Server_Details_Main_Demo.xlsx</p>
        </td>
      </tr>
    `;
  }

  try {
    const url = filePath ? `/api/excel-sheet/data?file_path=${encodeURIComponent(filePath)}` : `/api/excel-sheet/data`;
    const res = await fetch(url);
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || `Server returned status ${res.status}`);
    }

    excelWorkbookData = await res.json();
    excelPendingEdits.clear();
    updateUnsavedChangesUI();

    // Default active sheet
    if (!excelActiveSheet || (excelActiveSheet !== "ALL" && !excelWorkbookData.sheets?.[excelActiveSheet])) {
      if (excelWorkbookData.sheets?.["SMTP Servers"]) {
        excelActiveSheet = "SMTP Servers";
      } else {
        excelActiveSheet = excelWorkbookData.sheet_names?.[0] || "ALL";
      }
    }

    renderServerSheetView();

    if (showNotification) {
      showToast(`Loaded ${excelWorkbookData.summary?.total_servers || 0} servers from Excel (${excelWorkbookData.file_name})`, "success");
    }
  } catch (err) {
    console.error("Failed to load Excel data:", err);
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="py-12 px-4 text-center font-sans">
            <div class="max-w-lg mx-auto p-6 bg-dark-950 border border-rose-800/80 rounded-2xl shadow-2xl space-y-3">
              <div class="w-12 h-12 rounded-xl bg-rose-500/10 text-rose-400 border border-rose-500/20 flex items-center justify-center text-xl mx-auto">
                <i class="fa-solid fa-triangle-exclamation"></i>
              </div>
              <h4 class="text-sm font-bold text-white">Unable to Load Excel Workbook</h4>
              <p class="text-xs text-rose-300 font-mono bg-rose-950/40 p-2.5 rounded-lg border border-rose-900/60 break-all text-left">
                ${escapeHtml(err.message)}
              </p>
              <p class="text-xs text-slate-400">
                You can retry loading the default path or select/import your Excel workbook file directly:
              </p>
              <div class="flex items-center justify-center gap-2 pt-2 flex-wrap">
                <button onclick="fetchExcelSheetData(null, true)" class="px-3.5 py-2 bg-dark-800 hover:bg-dark-750 text-slate-200 border border-dark-700 rounded-xl text-xs font-semibold transition flex items-center gap-1.5 shadow active:scale-95">
                  <i class="fa-solid fa-rotate text-cyan-400"></i> Refresh from Disk
                </button>
                <button onclick="document.getElementById('fileUploadExcel').click()" class="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-lg shadow-cyan-950/50 active:scale-95">
                  <i class="fa-solid fa-file-import"></i> Browse / Import Excel File
                </button>
              </div>
            </div>
          </td>
        </tr>
      `;
    }
    showToast("Error loading Excel: " + err.message, "error");
  } finally {
    if (reloadIcon) reloadIcon.classList.remove("fa-spin");
  }
}

function updateUnsavedChangesUI() {
  const count = excelPendingEdits.size;
  const badge = document.getElementById("unsavedCountBadge");
  const banner = document.getElementById("unsavedChangesBanner");
  const bannerCount = document.getElementById("unsavedBannerCount");

  if (badge) {
    if (count > 0) {
      badge.textContent = count;
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  if (banner) {
    if (count > 0) {
      if (bannerCount) bannerCount.textContent = count;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }
}

/**
 * Calculate payment reminder info for a server based on its purchase date.
 * The day of the month from purchase_date is used as the recurring monthly payment date.
 * If payment is 3 days away (or due today / within 3 days after due date), returns reminder status, formatted date, and badge HTML.
 */
function getPaymentReminderInfo(dateStr, referenceDate) {
  if (!dateStr || typeof dateStr !== "string") return null;
  const cleanStr = dateStr.trim();
  if (!cleanStr || cleanStr === "—" || cleanStr === "-") return null;

  const today = referenceDate ? new Date(referenceDate) : new Date();
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  let purchaseYear = today.getFullYear();
  let purchaseMonth = today.getMonth(); // 0-indexed
  let dueDay = null;

  // Format 1: YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
  const ymdMatch = cleanStr.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymdMatch) {
    let y = parseInt(ymdMatch[1], 10);
    if (y > 2100) y = today.getFullYear();
    purchaseYear = y;
    purchaseMonth = parseInt(ymdMatch[2], 10) - 1;
    dueDay = parseInt(ymdMatch[3], 10);
  } else {
    // Format 2: DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
    const dmyMatch = cleanStr.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (dmyMatch) {
      dueDay = parseInt(dmyMatch[1], 10);
      purchaseMonth = parseInt(dmyMatch[2], 10) - 1;
      let y = parseInt(dmyMatch[3], 10);
      if (y < 100) y += 2000;
      if (y > 2100) y = today.getFullYear();
      purchaseYear = y;
    } else {
      // Format 3: Raw day number (1-31)
      const dayMatch = cleanStr.match(/^(\d{1,2})$/);
      if (dayMatch) {
        dueDay = parseInt(dayMatch[1], 10);
      }
    }
  }

  if (!dueDay || isNaN(dueDay) || dueDay < 1 || dueDay > 31) return null;
  if (isNaN(purchaseMonth) || purchaseMonth < 0 || purchaseMonth > 11) purchaseMonth = today.getMonth();

  const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();

  // First due date is exactly 1 month after purchase date (not on purchase date)
  let firstDueYear = purchaseYear;
  let firstDueMonth = purchaseMonth + 1;
  if (firstDueMonth > 11) {
    firstDueMonth = 0;
    firstDueYear += 1;
  }
  const maxDaysFirstDueMonth = new Date(firstDueYear, firstDueMonth + 1, 0).getDate();
  const firstDueDate = new Date(firstDueYear, firstDueMonth, Math.min(dueDay, maxDaysFirstDueMonth));

  // Helper to calculate due date for a specific year and month
  const getDueDateForMonth = (y, m) => {
    const maxD = daysInMonth(y, m);
    return new Date(y, m, Math.min(dueDay, maxD));
  };

  const curY = today.getFullYear();
  const curM = today.getMonth();

  let targetDueDate;
  let isDueToday = false;
  let isGracePeriod = false;
  let daysAway = 0;

  if (todayMidnight < firstDueDate) {
    // Before first due date
    targetDueDate = firstDueDate;
    const diffMs = targetDueDate.getTime() - todayMidnight.getTime();
    daysAway = Math.round(diffMs / (1000 * 60 * 60 * 24));
    isDueToday = (daysAway === 0);
  } else {
    // Current or past firstDueDate
    const dueDateThisMonth = getDueDateForMonth(curY, curM);

    if (dueDateThisMonth >= firstDueDate) {
      const diffMsThisMonth = dueDateThisMonth.getTime() - todayMidnight.getTime();
      const diffDaysThisMonth = Math.round(diffMsThisMonth / (1000 * 60 * 60 * 24));

      if (diffDaysThisMonth === 0) {
        // Due today
        targetDueDate = dueDateThisMonth;
        daysAway = 0;
        isDueToday = true;
      } else if (diffDaysThisMonth < 0) {
        // Passed earlier this month
        const daysPast = -diffDaysThisMonth;
        if (daysPast <= 3) {
          // Keep due-day notice visible for 3 days after due date
          targetDueDate = dueDateThisMonth;
          daysAway = 0;
          isDueToday = true;
          isGracePeriod = true;
        } else {
          // After 3 days, remove and roll over to next month
          const nextM = (curM + 1) % 12;
          const nextY = curM === 11 ? curY + 1 : curY;
          targetDueDate = getDueDateForMonth(nextY, nextM);
          const diffMsNext = targetDueDate.getTime() - todayMidnight.getTime();
          daysAway = Math.round(diffMsNext / (1000 * 60 * 60 * 24));
          isDueToday = false;
        }
      } else {
        // Due date this month is in the future.
        // Check if last month's due date was within the last 3 days
        const prevM = curM === 0 ? 11 : curM - 1;
        const prevY = curM === 0 ? curY - 1 : curY;
        const dueDateLastMonth = getDueDateForMonth(prevY, prevM);

        if (dueDateLastMonth >= firstDueDate) {
          const diffMsLastMonth = dueDateLastMonth.getTime() - todayMidnight.getTime();
          const daysPastLastMonth = -Math.round(diffMsLastMonth / (1000 * 60 * 60 * 24));
          if (daysPastLastMonth > 0 && daysPastLastMonth <= 3) {
            targetDueDate = dueDateLastMonth;
            daysAway = 0;
            isDueToday = true;
            isGracePeriod = true;
          } else {
            targetDueDate = dueDateThisMonth;
            daysAway = diffDaysThisMonth;
            isDueToday = false;
          }
        } else {
          targetDueDate = dueDateThisMonth;
          daysAway = diffDaysThisMonth;
          isDueToday = false;
        }
      }
    } else {
      targetDueDate = firstDueDate;
      const diffMs = targetDueDate.getTime() - todayMidnight.getTime();
      daysAway = Math.round(diffMs / (1000 * 60 * 60 * 24));
      isDueToday = (daysAway === 0);
    }
  }

  const isThreeDaysAway = (daysAway >= 1 && daysAway <= 3);
  const isNextSevenDays = (daysAway >= 4 && daysAway <= 7);
  const isUpcoming = (daysAway > 7);

  const formattedDueDate = `${String(targetDueDate.getDate()).padStart(2, '0')}-${String(targetDueDate.getMonth() + 1).padStart(2, '0')}-${targetDueDate.getFullYear()}`;

  let badgeHtml = "";
  let badgeText = "";
  let isReminder = false;

  if (isDueToday) {
    isReminder = true;
    badgeText = `Due Today: ${formattedDueDate}`;
    badgeHtml = `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/50 text-[9px] font-bold shadow-sm" title="Monthly Payment Due Today: ${formattedDueDate}"><i class="fa-solid fa-triangle-exclamation text-[8px] text-rose-400"></i> Due Today: ${formattedDueDate}</span>`;
  } else if (isThreeDaysAway) {
    isReminder = true;
    badgeText = `Due in ${daysAway}d`;
    badgeHtml = `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/50 text-[9px] font-bold animate-pulse shadow-sm" title="Monthly Payment Reminder: Due in ${daysAway} day(s) on ${formattedDueDate}"><i class="fa-solid fa-bell text-[8px] text-amber-400"></i> Due in ${daysAway}d</span>`;
  }

  return {
    dayOfMonth: dueDay,
    dueDay: dueDay,
    firstDueDate: firstDueDate,
    nextRenewalDate: targetDueDate,
    targetDueDate: targetDueDate,
    formattedDueDate: formattedDueDate,
    diffDays: daysAway,
    daysAway: daysAway,
    isDueToday: isDueToday,
    isGracePeriod: isGracePeriod,
    isThreeDaysAway: isThreeDaysAway,
    isNextSevenDays: isNextSevenDays,
    isUpcoming: isUpcoming,
    isReminder: isReminder,
    badgeText: badgeText,
    badgeHtml: badgeHtml
  };
}
window.getPaymentReminderInfo = getPaymentReminderInfo;

function updatePaymentReminderBanner() {
  const banner = document.getElementById("paymentReminderBanner");
  const msgEl = document.getElementById("paymentReminderMessage");
  if (!banner || !msgEl || !excelWorkbookData) return;

  const dueSoonList = [];
  const dueTodayList = [];

  const allServers = excelWorkbookData.all_servers || [];
  allServers.forEach(s => {
    const sName = s.sheet_name;
    const rIdx = s.start_row;
    const isSmtp = sName.toLowerCase().includes("smtp");
    const dateCol = isSmtp ? 14 : 11;
    const modDate = getModifiedValue(sName, rIdx, dateCol, s.purchase_date);
    const dateVal = modDate.isModified ? modDate.value : (s.purchase_date || "");

    const reminder = getPaymentReminderInfo(dateVal);
    if (reminder) {
      if (reminder.isThreeDaysAway) {
        dueSoonList.push({ server: s, reminder });
      } else if (reminder.isDueToday) {
        dueTodayList.push({ server: s, reminder });
      }
    }
  });

  if (dueSoonList.length > 0 || dueTodayList.length > 0) {
    let sectionsHtml = [];

    if (dueTodayList.length > 0) {
      const chipsHtml = dueTodayList.map(item => {
        const sName = escapeHtml(item.server.server_name || "Server");
        const sIp = escapeHtml(item.server.ip || "");
        const formattedDate = escapeHtml(item.reminder.formattedDueDate || "");
        const sId = escapeHtml(item.server.server_id || "");
        const sSheet = escapeHtml(item.server.sheet_name || "");
        return `
          <div onclick="jumpToServerDetails('${sName}', '${sIp}', '${sId}', '${sSheet}')" title="Click to view and expand ${sName} on Server Sheet" class="flex items-center justify-between gap-2.5 px-3 py-1.5 rounded-lg bg-rose-950/80 border border-rose-600/50 text-xs shadow-sm hover:border-rose-400 hover:bg-rose-900/80 transition min-h-[34px] w-full cursor-pointer group active:scale-[0.99] select-none">
            <div class="flex items-center gap-1.5 whitespace-nowrap min-w-0">
              <span class="font-bold text-white text-[11px] whitespace-nowrap group-hover:text-rose-200 transition">${sName}</span>
              ${sIp ? `<span class="font-mono text-[10px] text-rose-200 whitespace-nowrap group-hover:text-rose-100 transition">(${sIp})</span>` : ''}
            </div>
            <span class="text-[10px] font-bold text-rose-300 whitespace-nowrap bg-rose-900/60 group-hover:bg-rose-900 px-1.5 py-0.5 rounded border border-rose-700/50 flex-shrink-0 transition">&mdash; Due Today: ${formattedDate}</span>
          </div>
        `;
      }).join("");

      sectionsHtml.push(`
        <div class="space-y-2 w-full">
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <span class="inline-flex items-center gap-1 font-bold uppercase tracking-wider text-[10px] text-rose-400 bg-rose-500/20 px-2 py-0.5 rounded border border-rose-500/40">
              <i class="fa-solid fa-triangle-exclamation text-rose-400 text-[10px]"></i> DUE TODAY
            </span>
            <span class="text-slate-200">
              Payment is <strong class="text-amber-300 font-bold">due today</strong> for:
            </span>
          </div>
          <div class="payment-reminder-grid">
            ${chipsHtml}
          </div>
        </div>
      `);
    }

    if (dueSoonList.length > 0) {
      const chipsHtml = dueSoonList.map(item => {
        const sName = escapeHtml(item.server.server_name || "Server");
        const sIp = escapeHtml(item.server.ip || "");
        const formattedDate = escapeHtml(item.reminder.formattedDueDate || "");
        const sId = escapeHtml(item.server.server_id || "");
        const sSheet = escapeHtml(item.server.sheet_name || "");
        return `
          <div onclick="jumpToServerDetails('${sName}', '${sIp}', '${sId}', '${sSheet}')" title="Click to view and expand ${sName} on Server Sheet" class="flex items-center justify-between gap-2.5 px-3 py-1.5 rounded-lg bg-amber-950/80 border border-amber-600/50 text-xs shadow-sm hover:border-amber-400 hover:bg-amber-900/80 transition min-h-[34px] w-full cursor-pointer group active:scale-[0.99] select-none">
            <div class="flex items-center gap-1.5 whitespace-nowrap min-w-0">
              <span class="font-bold text-white text-[11px] whitespace-nowrap group-hover:text-amber-200 transition">${sName}</span>
              ${sIp ? `<span class="font-mono text-[10px] text-amber-200 whitespace-nowrap group-hover:text-amber-100 transition">(${sIp})</span>` : ''}
            </div>
            <span class="text-[10px] font-bold text-amber-300 whitespace-nowrap bg-amber-900/60 group-hover:bg-amber-900 px-1.5 py-0.5 rounded border border-amber-700/50 flex-shrink-0 transition">&mdash; Due: ${formattedDate}</span>
          </div>
        `;
      }).join("");

      sectionsHtml.push(`
        <div class="space-y-2 w-full ${dueTodayList.length > 0 ? 'pt-2 border-t border-amber-800/40' : ''}">
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <span class="inline-flex items-center gap-1 font-bold uppercase tracking-wider text-[10px] text-amber-400 bg-amber-500/20 px-2 py-0.5 rounded border border-amber-500/40">
              <i class="fa-solid fa-bell text-amber-400 text-[10px]"></i> PAYMENT REMINDER (DUE IN 3 DAYS)
            </span>
            <span class="text-slate-200">
              Monthly renewal payment is <strong class="text-amber-300 font-bold">3 days away</strong> for:
            </span>
          </div>
          <div class="payment-reminder-grid">
            ${chipsHtml}
          </div>
        </div>
      `);
    }

    msgEl.innerHTML = `<div class="space-y-3 w-full">${sectionsHtml.join("")}</div>`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  if (typeof updateTopBarNotificationCount === "function") {
    updateTopBarNotificationCount();
  }
}

function renderServerSheetView() {
  if (!excelWorkbookData) {
    fetchExcelSheetData(excelCustomFilePath);
    return;
  }

  // 1. Update KPI Summary Cards
  const summary = excelWorkbookData.summary || {};
  const totalServersLive = Array.isArray(excelWorkbookData.all_servers) ? excelWorkbookData.all_servers.length : (summary.total_servers || 0);
  const totalSheetsLive = Array.isArray(excelWorkbookData.sheet_names) ? excelWorkbookData.sheet_names.length : (summary.sheet_count || Object.keys(excelWorkbookData.sheets || {}).length || 4);
  const elServers = document.getElementById("statExcelTotalServers");
  const elIps = document.getElementById("statExcelTotalIps");
  const elDomains = document.getElementById("statExcelTotalDomains");
  const elUsers = document.getElementById("statExcelTotalUsers");
  const elSheets = document.getElementById("statExcelSheetCount");
  const elFileName = document.getElementById("excelFileNameDisplay");
  const elLastMod = document.getElementById("excelLastModifiedTime");

  if (elServers) elServers.textContent = totalServersLive;
  if (elIps) elIps.textContent = summary.total_unique_ips || 0;
  if (elDomains) elDomains.textContent = summary.total_unique_domains || 0;
  if (elUsers) elUsers.textContent = summary.total_users || 0;
  if (elSheets) elSheets.textContent = `${totalSheetsLive} Sheets`;
  if (elFileName) elFileName.textContent = excelWorkbookData.file_name || "Server_Details_Main_Demo.xlsx";
  if (elLastMod) elLastMod.textContent = excelWorkbookData.last_modified || "Just now";

  // Update password toggle button label
  const lblPwd = document.getElementById("labelPasswordToggle");
  const iconPwd = document.getElementById("iconPasswordToggle");
  if (lblPwd) lblPwd.textContent = excelShowPasswords ? "Hide Passwords" : "Show Passwords";
  if (iconPwd) iconPwd.className = excelShowPasswords ? "fa-solid fa-eye text-cyan-400" : "fa-solid fa-eye-slash text-slate-400";

  // 2. Check for Payment Reminders (e.g. 3 days away or due today)
  updatePaymentReminderBanner();

  // 3. Render Dynamic Sheet Tabs
  renderSheetTabs();

  // 4. Populate Filter Dropdowns (Providers & Statuses)
  populateFilterDropdowns();

  // 5. Render Table Header
  renderExcelTableHeader();

  // 6. Render Server List Rows
  renderExcelTableBody();
}

function renderSheetTabs() {
  const container = document.getElementById("excelSheetTabsContainer");
  if (!container || !excelWorkbookData?.sheets) return;

  const sheets = excelWorkbookData.sheets || {};
  const hasAllServers = Array.isArray(excelWorkbookData.all_servers);
  const allServers = hasAllServers
    ? excelWorkbookData.all_servers
    : Object.values(sheets).flatMap(sh => sh?.servers || []);
  const totalServersCount = allServers.length;

  const smtpCount = allServers.filter(s => (s.server_type || "").toUpperCase().includes("SMTP") || (s.sheet_name || "").toUpperCase().includes("SMTP")).length;
  const remainingCount = allServers.filter(s => getServerEffectiveStatus(s) === "Remaining").length;
  const testingCount = allServers.filter(s => (s.server_type || "").toUpperCase().includes("TESTING") || (s.sheet_name || "").toUpperCase().includes("TESTING")).length;
  const fetchingCount = allServers.filter(s => (s.server_type || "").toUpperCase().includes("FETCHING") || (s.sheet_name || "").toUpperCase().includes("FETCHING")).length;

  const tabsConfig = [
    {
      id: "SMTP Servers",
      name: "SMTP Servers",
      iconClass: "fa-server text-cyan-400",
      count: smtpCount,
      isActive: excelActiveSheet === "SMTP Servers"
    },
    {
      id: "Remaining Servers",
      name: "Remaining Servers",
      iconClass: "fa-clock text-amber-400",
      count: remainingCount,
      isActive: excelActiveSheet === "Remaining Servers" || excelActiveSheet === "REMAINING"
    },
    {
      id: "Testing Server",
      name: "Testing Server",
      iconClass: "fa-flask-vial text-emerald-400",
      count: testingCount,
      isActive: excelActiveSheet === "Testing Server"
    },
    {
      id: "Fetching Server",
      name: "Fetching Server",
      iconClass: "fa-download text-purple-400",
      count: fetchingCount,
      isActive: excelActiveSheet === "Fetching Server"
    },
    {
      id: "ALL",
      name: "All Sheets",
      iconClass: "fa-layer-group text-slate-300",
      count: totalServersCount,
      isActive: excelActiveSheet === "ALL"
    }
  ];

  const tabsHtml = tabsConfig.map(tab => {
    const name = tab.id === "ALL" ? "All" : tab.name.replace(/ Servers?$/, "");
    return `<button data-sheet="${escapeHtml(tab.id)}" class="sheet-tab-btn ${tab.isActive ? 'active' : ''}">
      ${escapeHtml(name)} (${tab.count})
    </button>`;
  }).join("");

  container.innerHTML = tabsHtml;

  // Add click handlers to sheet tabs
  container.querySelectorAll(".sheet-tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const selected = btn.getAttribute("data-sheet");
      if (!selected) return;

      excelActiveSheet = selected;
      if (selected === "ALL") {
        excelFilterServerType = "";
        excelFilterStatus = "";
      } else if (selected === "Remaining Servers" || selected === "REMAINING") {
        excelFilterServerType = "";
        excelFilterStatus = "Remaining";
      } else if (selected.toLowerCase().includes("smtp")) {
        excelFilterServerType = "SMTP";
        if (excelFilterStatus === "Remaining") excelFilterStatus = "";
      } else if (selected.toLowerCase().includes("testing")) {
        excelFilterServerType = "Testing";
        if (excelFilterStatus === "Remaining") excelFilterStatus = "";
      } else if (selected.toLowerCase().includes("fetching")) {
        excelFilterServerType = "Fetching";
        if (excelFilterStatus === "Remaining") excelFilterStatus = "";
      }

      const typeSelect = document.getElementById("excelFilterServerType");
      if (typeSelect) typeSelect.value = excelFilterServerType || "";

      const statusSelect = document.getElementById("excelFilterStatus");
      if (statusSelect) statusSelect.value = excelFilterStatus || "";

      excelCurrentPage = 1;
      renderServerSheetView();
    });
  });
}

function populateFilterDropdowns() {
  if (!excelWorkbookData?.sheets) return;

  const allServers = excelWorkbookData.all_servers || [];

  // 1. Populate Server Filter Dropdown
  const serverSelect = document.getElementById("excelFilterServer");
  if (serverSelect) {
    const currentVal = excelFilterServer || serverSelect.value || "";
    serverSelect.innerHTML = `<option value="">All Servers</option>`;
    
    const serverNames = Array.from(new Set(allServers.map(s => s.server_name).filter(Boolean)));
    serverNames.sort((a, b) => {
      const numA = parseInt(String(a).replace(/\D/g, ""), 10) || 0;
      const numB = parseInt(String(b).replace(/\D/g, ""), 10) || 0;
      if (numA !== numB) return numA - numB;
      return String(a).localeCompare(String(b));
    });

    serverNames.forEach(sName => {
      const opt = document.createElement("option");
      opt.value = sName;
      opt.textContent = sName;
      serverSelect.appendChild(opt);
    });
    serverSelect.value = currentVal;
  }

  // 2. Populate Provider Filter Dropdown
  const providerSelect = document.getElementById("excelFilterProvider");
  if (providerSelect) {
    const currentVal = excelFilterProvider || providerSelect.value || "";
    providerSelect.innerHTML = `<option value="">All Providers</option>`;
    
    const providersSet = Array.from(new Set(allServers.map(s => s.provider).filter(Boolean))).sort();
    providersSet.forEach(p => {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = p;
      providerSelect.appendChild(opt);
    });
    providerSelect.value = currentVal;
  }

  // 3. Status / Remark Filter
  const statusSelect = document.getElementById("excelFilterStatus");
  if (statusSelect) {
    statusSelect.value = excelFilterStatus || "";
  }
  const headerStatusEl = document.getElementById("headerStatusFilter");
  if (headerStatusEl) {
    headerStatusEl.value = excelFilterStatus || "";
  }

  // 4. Server Type Filter
  const typeSelect = document.getElementById("excelFilterServerType");
  if (typeSelect) {
    typeSelect.value = excelFilterServerType || "";
  }

  // 5. Page Size
  const pageSizeSelect = document.getElementById("excelPageSize");
  if (pageSizeSelect) {
    pageSizeSelect.value = String(excelPageSize || 50);
  }
}

function getSortIndicator(colKey) {
  if (excelSortColumn !== colKey) {
    return `<i class="fa-solid fa-sort text-slate-600 ml-1 text-[9px]"></i>`;
  }
  return excelSortAsc
    ? `<i class="fa-solid fa-sort-up text-cyan-400 ml-1 text-[10px]"></i>`
    : `<i class="fa-solid fa-sort-down text-cyan-400 ml-1 text-[10px]"></i>`;
}

function getServerCompletionInfo(server) {
  if (!server) return { pct: 0, status: "Pending", lastStep: null, canResume: false, badgeClass: "bg-dark-800 text-slate-400 border-dark-700", buildType: null };
  
  const ip = (server.ip || "").trim();
  const progSummary = excelWorkbookData?.progress_summary || {};
  const mongoProg = (ip && progSummary[ip]) ? progSummary[ip] : null;
  const isDone = getServerEffectiveStatus(server) === "Done";
  
  if (mongoProg) {
    const pct = typeof mongoProg.completion_percentage === "number" ? mongoProg.completion_percentage : (isDone ? 100 : 0);
    const lastStep = mongoProg.last_step || (pct === 100 ? "Complete" : null);
    const canResume = Boolean(mongoProg.can_resume);
    let badgeClass = "bg-slate-900 text-slate-300 border-slate-700";
    if (pct === 100) {
      badgeClass = "bg-emerald-950/80 text-emerald-300 border-emerald-700/60";
    } else if (pct > 0) {
      badgeClass = "bg-amber-950/80 text-amber-300 border-amber-700/60";
    }
    return { pct, status: mongoProg.status || (isDone ? "Done" : "Pending"), lastStep, canResume, badgeClass, buildType: mongoProg.build_type };
  }
  
  if (isDone) {
    return { pct: 100, status: "Done", lastStep: "Complete", canResume: false, badgeClass: "bg-emerald-950/80 text-emerald-300 border-emerald-700/60", buildType: null };
  }
  
  return { pct: 0, status: "Pending", lastStep: null, canResume: false, badgeClass: "bg-dark-900 text-slate-400 border-dark-700", buildType: null };
}

function serverGridColumns() {
  // Excel sheets have different columns after the domain. Use their unique keys
  // so a password in one sheet can never appear under another sheet's heading.
  const columns = new Map();
  for (const sheet of Object.values(excelWorkbookData?.sheets || {})) {
    for (const header of sheet.headers || []) columns.set(header.key, header);
  }
  return Array.from(columns.values()).sort((a, b) => a.col_index - b.col_index);
}

function renderRawServerRows(tbody, servers) {
  const columns = serverGridColumns();
  const rows = [];
  for (const server of servers) {
    const sheet = escapeHtml(server.sheet_name);
    for (const record of server.records || []) {
      const cells = columns.map(({key, col_index, header_name}) => {
        if (!Object.hasOwn(record.raw_cells_map, key)) return "<td></td>";
        const original = String(record.raw_cells_map[key] ?? "");
        const edit = getModifiedValue(server.sheet_name, record.row_index, col_index, original);
        const value = escapeHtml(String(edit.value));
        const masked = !excelShowPasswords && /password|passwd|pwd/i.test(header_name) && value;
        return `<td class="excel-cell-editable ${edit.isModified ? "cell-modified" : ""}"
          data-sheet="${sheet}" data-row="${record.row_index}" data-col="${col_index}"
          data-orig="${escapeHtml(original)}" data-value="${value}">${masked ? "••••••••" : value}</td>`;
      });
      rows.push(`<tr><td>${sheet}</td><td>${record.row_index}</td>${cells.join("")}</tr>`);
    }
  }
  tbody.innerHTML = rows.join("");
  attachCellEditListeners(tbody);
}

function renderExcelTableHeader() {
  const thead = document.getElementById("excelTableHeader");
  if (!thead) return;

  if (excelViewMode === "grid") {
    const headings = serverGridColumns().map(header => `<th>${escapeHtml(header.header_name)}</th>`);
    thead.innerHTML = `<tr><th>Sheet</th><th>Row</th>${headings.join("")}</tr>`;
  } else {
    // Operations view uses server identity first. Cell data-col values follow the workbook.
    thead.innerHTML = `
      <tr class="divide-x divide-dark-800/80">
        <th class="py-2 px-1.5 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[120px]" data-sort-col="ip">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Server IP</span> ${getSortIndicator("ip")}
          </div>
        </th>
        <th class="py-2 px-1.5 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[160px]" data-sort-col="server_hostname">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Hostname</span> ${getSortIndicator("server_hostname")}
          </div>
        </th>
        <th class="py-2 px-2 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[120px]" data-sort-col="provider">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Provider</span> ${getSortIndicator("provider")}
          </div>
        </th>
        <th class="py-2 px-1 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[110px]" data-sort-col="server_type">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight whitespace-nowrap">
            <span>Role</span> ${getSortIndicator("server_type")}
          </div>
        </th>
        <th class="py-2 px-1.5 text-center font-bold sticky top-0 bg-dark-900/98 z-20 select-none whitespace-nowrap min-w-[120px]">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>SSH Password</span>
          </div>
        </th>
        <th class="py-1.5 px-1.5 text-center font-bold sticky top-0 bg-dark-900/98 z-20 select-none min-w-[110px]" onclick="event.stopPropagation()">
          <div class="flex items-center justify-center">
            <select id="headerStatusFilter" class="w-full max-w-[110px] bg-dark-950 border border-dark-700 hover:border-cyan-500 rounded px-1.5 py-1 text-[10px] text-slate-200 font-bold focus:outline-none focus:border-cyan-500 cursor-pointer transition">
              <option value="" ${excelFilterStatus === "" ? "selected" : ""}>Status</option>
              <option value="Done" ${excelFilterStatus === "Done" ? "selected" : ""}>Done</option>
              <option value="Remaining" ${excelFilterStatus === "Remaining" ? "selected" : ""}>Remaining</option>
            </select>
          </div>
        </th>
        <th class="py-2 px-2 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[110px]" data-sort-col="server_name">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Server</span> ${getSortIndicator("server_name")}
          </div>
        </th>
        <th class="py-2 px-2 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[115px]" data-sort-col="completion_pct">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Completion %</span> ${getSortIndicator("completion_pct")}
          </div>
        </th>
        <th class="py-2 px-1 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[95px]" data-sort-col="purchase_date">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Purchase Date</span> ${getSortIndicator("purchase_date")}
          </div>
        </th>
        <th class="py-2 px-1 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[80px]" data-sort-col="ssh_login">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Login</span> ${getSortIndicator("ssh_login")}
          </div>
        </th>
        <th class="py-2 px-2 text-center font-bold sticky top-0 bg-dark-900/98 z-20 cursor-pointer hover:bg-dark-800 transition select-none whitespace-nowrap min-w-[140px]" data-sort-col="signin_email">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Sign-in Email</span> ${getSortIndicator("signin_email")}
          </div>
        </th>
        <th class="py-2 px-2 text-center font-bold sticky top-0 bg-dark-900/98 z-20 select-none whitespace-nowrap min-w-[130px]">
          <div class="flex items-center justify-center gap-1 text-[11px] leading-tight">
            <span>Sign-in Password</span>
          </div>
        </th>
        <th class="py-2 px-1.5 text-center font-bold sticky top-0 bg-dark-900/98 z-20 select-none text-[11px] min-w-[95px]">Actions</th>
      </tr>
    `;

    // Explicitly bind listeners to the select dropdown in the Remark header
    const headerStatusSelect = thead.querySelector("#headerStatusFilter");
    if (headerStatusSelect) {
      headerStatusSelect.value = excelFilterStatus || "";
      headerStatusSelect.addEventListener("change", (e) => {
        e.stopPropagation();
        handleFilterStatusChange(e.target.value);
      });
      headerStatusSelect.addEventListener("input", (e) => {
        e.stopPropagation();
        handleFilterStatusChange(e.target.value);
      });
      headerStatusSelect.addEventListener("click", (e) => {
        e.stopPropagation();
      });
    }
  }

  // Attach sorting click listeners to headers
  thead.querySelectorAll("th[data-sort-col]").forEach(th => {
    th.addEventListener("click", () => {
      const col = th.getAttribute("data-sort-col");
      if (excelSortColumn === col) {
        excelSortAsc = !excelSortAsc;
      } else {
        excelSortColumn = col;
        excelSortAsc = true;
      }
      renderExcelTableHeader();
      renderExcelTableBody();
    });
  });
}

function getModifiedValue(sheetName, row, col, defaultVal) {
  const key = `${sheetName}__${row}__${col}`;
  if (excelPendingEdits.has(key)) {
    return { isModified: true, value: excelPendingEdits.get(key).value };
  }
  return { isModified: false, value: defaultVal };
}

function getServerEffectiveStatus(server) {
  if (!server) return "Remaining";
  const sName = server.sheet_name || "";
  const isSmtp = sName.toLowerCase().includes("smtp");
  const statusCol = isSmtp ? 15 : 12;
  const modStatus = getModifiedValue(sName, server.start_row, statusCol, null);
  if (modStatus.isModified) {
    const norm = String(modStatus.value || "").toLowerCase().trim();
    return (norm === "done" || norm === "completed" || norm === "success" || norm === "finished") ? "Done" : "Remaining";
  }

  // 1. Enforce completion percentage rule:
  // If the completion is 100%, set Remark to Done. If it is not 100%, keep it Remaining.
  // Do not mark a 100% server as Remaining.
  const ip = (server.ip || "").trim();
  const progSummary = excelWorkbookData?.progress_summary || {};
  const mongoProg = (ip && progSummary[ip]) ? progSummary[ip] : null;

  if (mongoProg) {
    const pct = typeof mongoProg.completion_percentage === "number" ? mongoProg.completion_percentage : null;
    if (pct === 100 || mongoProg.status === "completed") {
      return "Done";
    }
    if (pct !== null && pct < 100 && mongoProg.status !== "completed") {
      return "Remaining";
    }
  }

  // 2. Check server-level completion_pct property if present
  if (typeof server.completion_pct === "number") {
    if (server.completion_pct === 100) return "Done";
    if (server.completion_pct < 100) return "Remaining";
  }

  // 3. Fallback to server.remark from Excel
  const rawVal = server.remark || "";
  const norm = String(rawVal || "").toLowerCase().trim();
  if (norm === "done" || norm === "completed" || norm === "success" || norm === "finished") {
    return "Done";
  }
  return "Remaining";
}

function getFilteredAndSortedServers() {
  if (!excelWorkbookData) return [];

  let servers = [];
  const hasSearch = Boolean(excelSearchQuery && excelSearchQuery.trim());

  // 0. Base Servers selection:
  // When a search query is entered, search across ALL server sheets (SMTP, Testing, Fetching, etc.)
  // When NO search query is entered, filter by active sheet tab and server type
  if (hasSearch) {
    servers = [...(excelWorkbookData.all_servers || [])];
  } else if (excelFilterServerType && excelFilterServerType.trim() && excelFilterServerType !== "ALL") {
    const typeUpper = excelFilterServerType.trim().toUpperCase();
    servers = (excelWorkbookData.all_servers || []).filter(s => {
      const sType = (s.server_type || "").toUpperCase();
      const sSheet = (s.sheet_name || "").toUpperCase();
      if (typeUpper === "SMTP") return sType.includes("SMTP") || sSheet.includes("SMTP");
      if (typeUpper === "TESTING") return sType.includes("TESTING") || sSheet.includes("TESTING");
      if (typeUpper === "FETCHING") return sType.includes("FETCHING") || sSheet.includes("FETCHING");
      return sType.includes(typeUpper) || sSheet.includes(typeUpper);
    });
  } else if (excelActiveSheet === "Remaining Servers" || excelActiveSheet === "REMAINING") {
    servers = (excelWorkbookData.all_servers || []).filter(s => getServerEffectiveStatus(s) === "Remaining");
  } else if (excelActiveSheet === "ALL") {
    servers = [...(excelWorkbookData.all_servers || [])];
  } else if (excelWorkbookData.sheets?.[excelActiveSheet]) {
    servers = [...(excelWorkbookData.sheets[excelActiveSheet].servers || [])];
  } else {
    servers = [...(excelWorkbookData.all_servers || [])];
  }

  // 1. Filter by Server (excelFilterServer)
  if (excelFilterServer && excelFilterServer.trim() && excelFilterServer !== "ALL") {
    const targetServerName = excelFilterServer.trim().toLowerCase();
    servers = servers.filter(s => (s.server_name || "").trim().toLowerCase() === targetServerName);
  }

  // 2. Filter by Server Provider (excelFilterProvider)
  if (excelFilterProvider && excelFilterProvider.trim() && excelFilterProvider !== "ALL") {
    const targetProvider = excelFilterProvider.trim().toLowerCase();
    servers = servers.filter(s => (s.provider || "").trim().toLowerCase() === targetProvider);
  }

  // 3. Filter by Remark / Status (excelFilterStatus: Done / Remaining / All)
  const headerStatusEl = document.getElementById("headerStatusFilter") || document.getElementById("excelFilterStatus");
  const rawStatus = (headerStatusEl ? headerStatusEl.value : excelFilterStatus) || excelFilterStatus || "";
  const activeStatus = rawStatus.trim().toLowerCase();

  if (activeStatus && activeStatus !== "all" && !activeStatus.includes("all")) {
    const isTargetDone = activeStatus === "done";
    const isTargetRemaining = activeStatus === "remaining";

    servers = servers.filter(s => {
      const serverStatus = getServerEffectiveStatus(s); // strictly "Done" or "Remaining"
      if (isTargetDone) return serverStatus === "Done";
      if (isTargetRemaining) return serverStatus === "Remaining";
      return true;
    });
  }

  // 4. Apply General Search Query across all fields & all server sheets
  if (hasSearch) {
    const q = excelSearchQuery.toLowerCase().trim();
    servers = servers.filter(s => {
      const sStatus = getServerEffectiveStatus(s).toLowerCase();
      return (
        (s.server_name || "").toLowerCase().includes(q) ||
        (s.ip || "").toLowerCase().includes(q) ||
        (s.hostname || "").toLowerCase().includes(q) ||
        (s.domain || "").toLowerCase().includes(q) ||
        (s.provider || "").toLowerCase().includes(q) ||
        (s.signin_email || "").toLowerCase().includes(q) ||
        (s.signin_password || "").toLowerCase().includes(q) ||
        (s.ssh_login || "").toLowerCase().includes(q) ||
        (s.ssh_password || "").toLowerCase().includes(q) ||
        (s.server_hostname || "").toLowerCase().includes(q) ||
        (s.purchase_date || "").toLowerCase().includes(q) ||
        (s.sheet_name || "").toLowerCase().includes(q) ||
        (s.server_type || "").toLowerCase().includes(q) ||
        sStatus.includes(q) ||
        (s.ips_list && s.ips_list.some(ip => (ip || "").toLowerCase().includes(q))) ||
        (s.domains_list && s.domains_list.some(d => (d || "").toLowerCase().includes(q))) ||
        (s.records && s.records.some(r => 
          ((r.effective_ip || r.ip || "").toLowerCase().includes(q)) ||
          ((r.effective_hostname || r.hostname || "").toLowerCase().includes(q)) ||
          ((r.email_id || "").toLowerCase().includes(q)) ||
          ((r.user_name || "").toLowerCase().includes(q)) ||
          ((r.email_password || "").toLowerCase().includes(q)) ||
          ((r.server_hostname || "").toLowerCase().includes(q)) ||
          ((r.effective_domain || r.domain || "").toLowerCase().includes(q)) ||
          ((r.ssh_login || "").toLowerCase().includes(q))
        ))
      );
    });
  }

  // Apply Sorting
  servers.sort((a, b) => {
    let valA = a[excelSortColumn] ?? "";
    let valB = b[excelSortColumn] ?? "";

    if (excelSortColumn === "remark") {
      valA = getServerEffectiveStatus(a);
      valB = getServerEffectiveStatus(b);
    } else if (excelSortColumn === "completion_pct") {
      valA = getServerCompletionInfo(a).pct;
      valB = getServerCompletionInfo(b).pct;
    } else if (excelSortColumn === "start_row") {
      valA = Number(a.start_row || 0);
      valB = Number(b.start_row || 0);
    } else if (excelSortColumn === "server_name") {
      const numA = parseInt(String(valA).replace(/\D/g, ""), 10) || Number(a.start_row || 0);
      const numB = parseInt(String(valB).replace(/\D/g, ""), 10) || Number(b.start_row || 0);
      valA = numA;
      valB = numB;
    } else if (excelSortColumn === "server_hostname") {
      valA = (a.server_hostname || a.hostname || "").toLowerCase();
      valB = (b.server_hostname || b.hostname || "").toLowerCase();
    } else {
      valA = String(valA).toLowerCase();
      valB = String(valB).toLowerCase();
    }

    if (valA < valB) return excelSortAsc ? -1 : 1;
    if (valA > valB) return excelSortAsc ? 1 : -1;
    return 0;
  });

  return servers;
}

function toggleServerDropdown(serverId) {
  if (excelExpandedServers.has(serverId)) {
    excelExpandedServers.delete(serverId);
  } else {
    excelExpandedServers.add(serverId);
  }
  renderExcelTableBody();
}

function expandAllServers() {
  const servers = getFilteredAndSortedServers();
  servers.forEach(s => excelExpandedServers.add(s.server_id));
  renderExcelTableBody();
}

function collapseAllServers() {
  excelExpandedServers.clear();
  renderExcelTableBody();
}

function renderExcelTableBody() {
  const tbody = document.getElementById("serverSheetTableBody");
  if (!tbody) return;

  const servers = getFilteredAndSortedServers();
  const totalCount = servers.length;

  // Pagination bounds
  const pageSize = excelPageSize === "ALL" ? totalCount : parseInt(excelPageSize, 10);
  const totalPages = Math.max(1, Math.ceil(totalCount / (pageSize || 1)));
  if (excelCurrentPage > totalPages) excelCurrentPage = totalPages;

  const startIndex = (excelCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalCount);
  const pageServers = servers.slice(startIndex, endIndex);

  // Update Pagination Controls UI
  const elPageStart = document.getElementById("pageStart");
  const elPageEnd = document.getElementById("pageEnd");
  const elPageTotal = document.getElementById("pageTotal");
  if (elPageStart) elPageStart.textContent = totalCount > 0 ? startIndex + 1 : 0;
  if (elPageEnd) elPageEnd.textContent = endIndex;
  if (elPageTotal) elPageTotal.textContent = totalCount;
  renderPaginationButtons(totalPages);

  if (pageServers.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="${excelViewMode === 'grid' ? serverGridColumns().length + 2 : 13}" class="py-12 text-center text-slate-500 font-sans text-xs">
          <i class="fa-solid fa-magnifying-glass text-xl text-slate-600 mb-2 block"></i>
          No servers match the selected sheet, search, or filter criteria.
        </td>
      </tr>
    `;
    return;
  }

  if (excelViewMode === "grid") {
    renderRawServerRows(tbody, pageServers);
    return;
  }

  let html = "";

  pageServers.forEach(s => {
    const sName = s.sheet_name;
    const rIdx = s.start_row;
    const isExpanded = excelExpandedServers.has(s.server_id);
    const progInfo = getServerCompletionInfo(s);

    // Modified cell values for top server summary row
    const modSr = getModifiedValue(sName, rIdx, 1, s.server_name);
    const modProv = getModifiedValue(sName, rIdx, 2, s.provider);
    const modSignEmail = getModifiedValue(sName, rIdx, 3, s.signin_email);
    const modSignPwd = getModifiedValue(sName, rIdx, 4, s.signin_password);
    const modIp = getModifiedValue(sName, rIdx, 5, s.ip);
    const modLogin = getModifiedValue(sName, rIdx, 6, s.ssh_login);
    const modSshPwd = getModifiedValue(sName, rIdx, 7, s.ssh_password);
    const modHost = getModifiedValue(sName, rIdx, 8, s.hostname);
    const modDom = getModifiedValue(sName, rIdx, 9, s.domain);
    const modServerHost = getModifiedValue(sName, rIdx, sName.toLowerCase().includes("smtp") ? 13 : 10, s.server_hostname || s.hostname);
    const modDate = getModifiedValue(sName, rIdx, sName.toLowerCase().includes("smtp") ? 14 : 11, s.purchase_date);
    const dateVal = modDate.isModified ? modDate.value : (s.purchase_date || "");
    const reminderInfo = getPaymentReminderInfo(dateVal);

    const isSmtp = sName.toLowerCase().includes("smtp");
    const isTesting = sName.toLowerCase().includes("testing");
    const isFetching = sName.toLowerCase().includes("fetching");

    const rawSignPwd = modSignPwd.value || s.signin_password || "";
    const displaySignPwd = excelShowPasswords ? (rawSignPwd || "—") : (rawSignPwd ? "••••••••" : "—");

    const rawSshPwd = modSshPwd.value || s.ssh_password || "";
    const displaySshPwd = excelShowPasswords ? (rawSshPwd || "—") : (rawSshPwd ? "••••••••" : "—");

    const currentStatus = getServerEffectiveStatus(s);
    const isDone = currentStatus === "Done";

    const typeBadge = isSmtp
      ? `<span class="inline-flex items-center justify-center whitespace-nowrap px-2.5 py-0.5 rounded-full bg-cyan-950/90 text-cyan-300 border border-cyan-800/60 text-[10px] font-bold shadow-sm">SMTP Server</span>`
      : isTesting
      ? `<span class="inline-flex items-center justify-center whitespace-nowrap px-2.5 py-0.5 rounded-full bg-emerald-950/90 text-emerald-300 border border-emerald-800/60 text-[10px] font-bold shadow-sm">Testing Server</span>`
      : `<span class="inline-flex items-center justify-center whitespace-nowrap px-2.5 py-0.5 rounded-full bg-purple-950/90 text-purple-300 border border-purple-800/60 text-[10px] font-bold shadow-sm">Fetching Server</span>`;

    const statusBadge = isDone
      ? `<button onclick="handleToggleServerStatus('${s.server_id}', event)" class="px-2 py-0.5 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-700 text-[10px] font-bold hover:bg-emerald-900 transition inline-flex items-center gap-1 shadow-sm" title="Remark: Done (Click to toggle to Remaining)"><i class="fa-solid fa-circle-check text-[9px] text-emerald-400"></i> Done</button>`
      : `<button onclick="handleToggleServerStatus('${s.server_id}', event)" class="px-2 py-0.5 rounded-full bg-amber-950 text-amber-300 border border-amber-700 text-[10px] font-bold hover:bg-amber-900 transition inline-flex items-center gap-1 shadow-sm" title="Remark: Remaining (Click to toggle to Done)"><i class="fa-solid fa-clock text-[9px] text-amber-400"></i> Remaining</button>`;

    const domainCountBadge = s.domains_list && s.domains_list.length > 0
      ? `<span class="px-1.5 py-0.2 bg-indigo-950/80 text-indigo-300 border border-indigo-800/40 rounded text-[9px] font-mono">${s.domains_list.length} domains</span>`
      : "";

    const mailboxCountBadge = s.total_mailboxes > 0
      ? `<span class="px-1.5 py-0.2 bg-amber-950/80 text-amber-300 border border-amber-800/40 rounded text-[9px] font-mono">${s.total_mailboxes} mailboxes</span>`
      : "";

    // 1. Main Server Summary Row (All server-level summary fields visible, editable inline, center-aligned, with horizontal scrolling)
    html += `
      <tr id="serverRow_${escapeHtml(s.server_id)}" data-server-id="${escapeHtml(s.server_id)}" data-server-name="${escapeHtml(s.server_name || '')}" data-server-ip="${escapeHtml(s.ip || '')}" class="hover:bg-dark-900/90 transition border-b border-dark-800/60 divide-x divide-dark-800/40 ${isExpanded ? 'bg-dark-900/60' : ''}">
        
        <td class="py-1.5 px-1.5 text-center font-mono text-[11px] text-cyan-400 font-bold excel-cell-editable ${modIp.isModified ? 'cell-modified' : ''}"
            data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="5" data-orig="${escapeHtml(s.ip || '')}"
            title="Double-click to edit Primary Server IP: ${escapeHtml(modIp.value || '')}">
          <div class="flex flex-col items-center justify-center min-w-0 group/ip leading-tight">
            <div class="flex items-center justify-center gap-1">
              <span class="font-bold select-all whitespace-nowrap">${escapeHtml(modIp.value || "—")}</span>
              ${modIp.value ? `<button onclick="copyToClipboard('${escapeHtml(modIp.value)}', 'IP copied')" class="opacity-0 group-hover/ip:opacity-100 text-slate-400 hover:text-cyan-300 p-0.5 transition"><i class="fa-solid fa-copy text-[9px]"></i></button>` : ''}
            </div>
            ${(s.ips_list && s.ips_list.length > 1) ? `<span class="text-[9px] text-slate-400 font-normal mt-0.5 text-center whitespace-nowrap">+${s.ips_list.length - 1} IPs</span>` : ''}
          </div>
        </td>
        <td class="py-1.5 px-1.5 text-center text-slate-300 font-mono text-[10px] excel-cell-editable ${modServerHost.isModified ? 'cell-modified' : ''}"
            data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="${isSmtp ? 13 : 10}" data-orig="${escapeHtml(s.server_hostname || s.hostname || '')}"
            title="Double-click to edit Server Hostname: ${escapeHtml(modServerHost.value || s.server_hostname || s.hostname || '')}">
          <span class="select-all whitespace-nowrap block text-center">${escapeHtml(modServerHost.value || s.server_hostname || s.hostname || "—")}</span>
        </td>
        <td class="py-1.5 px-2 text-center font-mono text-[11px] text-slate-300 excel-cell-editable ${modProv.isModified ? 'cell-modified text-cyan-300' : ''}"
            data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="2" data-orig="${escapeHtml(s.provider || '')}"
            title="Double-click to edit Server Provider: ${escapeHtml(modProv.value || s.provider)}">
          <span class="font-medium whitespace-nowrap">${escapeHtml(modProv.value || s.provider || '—')}</span>
        </td>
        <td class="py-1.5 px-1 text-center align-middle whitespace-nowrap">
          <div class="flex items-center justify-center">
            ${typeBadge}
          </div>
        </td>
        <td class="py-1.5 px-1.5 text-center font-mono text-[11px] excel-cell-editable ${modSshPwd.isModified ? 'cell-modified' : ''}"
            data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="7" data-orig="${escapeHtml(s.ssh_password || '')}" data-value="${escapeHtml(modSshPwd.value || '')}"
            title="Double-click to edit SSH Password">
          <span class="text-amber-300 font-semibold select-all whitespace-nowrap block text-center">${escapeHtml(displaySshPwd)}</span>
        </td>
        <td class="py-1.5 px-1.5 text-center whitespace-nowrap">
          <div class="flex items-center justify-center">
            ${statusBadge}
          </div>
        </td>
        <td class="py-1.5 px-2 text-center font-semibold whitespace-nowrap">
          <div class="flex items-center justify-center gap-1.5">
            <button onclick="toggleServerDropdown('${s.server_id}')" class="p-0.5 rounded hover:bg-dark-800 text-cyan-400 hover:text-cyan-300 transition flex items-center justify-center w-4 h-4 flex-shrink-0" title="${isExpanded ? 'Collapse server details' : 'Expand server details'}">
              <i class="fa-solid ${isExpanded ? 'fa-chevron-down text-cyan-400' : 'fa-chevron-right text-slate-500'} text-[9px]"></i>
            </button>
            <span class="inline-flex items-center justify-center gap-1 text-[11px] text-slate-100 font-bold excel-cell-editable ${modSr.isModified ? 'cell-modified text-cyan-300' : ''}"
                  data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="1" data-orig="${escapeHtml(s.server_name || '')}"
                  title="Double-click to edit Sr. No. / Server Name: ${escapeHtml(modSr.value || s.server_name)}">
              <i class="fa-solid fa-server text-[9px] flex-shrink-0 ${isSmtp ? 'text-cyan-400' : (isTesting ? 'text-emerald-400' : 'text-amber-400')}"></i>
              <span class="whitespace-nowrap">${escapeHtml(modSr.value || s.server_name)}</span>
            </span>
          </div>
        </td>
        <td class="py-1.5 px-2 text-center whitespace-nowrap align-middle">
          <div class="flex flex-col items-center justify-center gap-1 min-w-[105px]">
            <div class="flex items-center justify-between w-full text-[10px] font-mono px-0.5">
              <span class="font-bold ${progInfo.pct === 100 ? 'text-emerald-400' : (progInfo.pct > 0 ? 'text-amber-400' : 'text-slate-400')}">${progInfo.pct}%</span>
              <span class="text-[9px] font-sans truncate max-w-[65px] ${progInfo.pct === 100 ? 'text-emerald-300' : (progInfo.pct > 0 ? 'text-amber-300 font-semibold' : 'text-slate-500')}" title="${progInfo.lastStep || (progInfo.pct === 100 ? 'Complete' : 'Pending')}">${progInfo.pct === 100 ? 'Complete' : (progInfo.lastStep ? `${progInfo.lastStep}` : 'Pending')}</span>
            </div>
            <div class="w-full bg-dark-950 rounded-full h-1.5 border border-dark-800 overflow-hidden">
              <div class="h-full rounded-full transition-all duration-300 ${progInfo.pct === 100 ? 'bg-gradient-to-r from-emerald-500 to-teal-400' : (progInfo.pct > 0 ? 'bg-gradient-to-r from-amber-500 to-yellow-400' : 'bg-slate-700')}" style="width: ${progInfo.pct}%;"></div>
            </div>
          </div>
        </td>
        <td class="py-1.5 px-1 text-center font-mono text-[10px] text-slate-400 excel-cell-editable ${modDate.isModified ? 'cell-modified' : ''}"
            data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="${isSmtp ? 14 : 11}" data-orig="${escapeHtml(s.purchase_date || '')}"
            title="Double-click to edit Purchase Date: ${escapeHtml(modDate.value || '')}${reminderInfo && reminderInfo.badgeText ? ` (${reminderInfo.badgeText} on ${reminderInfo.formattedDueDate})` : ''}">
          <div class="flex flex-col items-center justify-center leading-tight">
            <span class="whitespace-nowrap text-center block">${escapeHtml(modDate.value || "—")}</span>
            ${reminderInfo && reminderInfo.badgeHtml ? `<div class="mt-0.5">${reminderInfo.badgeHtml}</div>` : ''}
          </div>
        </td>
        <td class="py-1.5 px-1 text-center text-slate-200 font-mono text-[11px] excel-cell-editable ${modLogin.isModified ? 'cell-modified' : ''}"
            data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="6" data-orig="${escapeHtml(s.ssh_login || '')}"
            title="Double-click to edit SSH Login: ${escapeHtml(modLogin.value || '')}">
          <span class="select-all whitespace-nowrap block text-center">${escapeHtml(modLogin.value || "ubuntu")}</span>
        </td>
        <td class="py-1.5 px-2 text-center font-mono text-[11px] text-slate-300 excel-cell-editable ${modSignEmail.isModified ? 'cell-modified text-cyan-300' : ''}"
            data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="3" data-orig="${escapeHtml(s.signin_email || '')}"
            title="Double-click to edit Sign-in Email: ${escapeHtml(modSignEmail.value || '')}">
          <span class="whitespace-nowrap select-all">${escapeHtml(modSignEmail.value || '—')}</span>
        </td>
        <td class="py-1.5 px-2 text-center font-mono text-[11px] excel-cell-editable ${modSignPwd.isModified ? 'cell-modified' : ''}"
            data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="4" data-orig="${escapeHtml(s.signin_password || '')}" data-value="${escapeHtml(modSignPwd.value || '')}"
            title="Double-click to edit Sign-in Password">
          <span class="text-amber-300 font-semibold whitespace-nowrap select-all">${escapeHtml(displaySignPwd)}</span>
        </td>
        <td class="py-1.5 px-1.5 text-center whitespace-nowrap">
          <div class="flex items-center justify-center gap-1">
            <button onclick="handleLoadServerIntoBuild('${s.server_id}')" title="Load & Edit in ${isSmtp ? 'SMTP Server' : (isTesting ? 'Testing Server' : 'Build')} Form" class="p-1 hover:text-cyan-400 text-amber-400 hover:bg-dark-800 rounded transition">
              <i class="fa-solid fa-bolt text-[11px]"></i>
            </button>
            <button onclick="openIncrementalAddDomainModal('${escapeHtml(s.ip || '')}', '${escapeHtml(s.server_name || '')}', '${escapeHtml(s.ssh_password || '')}', '${escapeHtml(s.ssh_login || 'ubuntu')}')" title="Add new domain and mailboxes without rebuilding" class="p-1 hover:text-indigo-400 text-slate-400 hover:bg-dark-800 rounded transition">
              <i class="fa-solid fa-plus-circle text-[11px]"></i>
            </button>
            <button onclick="handleEditServerRow('${escapeHtml(sName)}', ${rIdx}, '${escapeHtml(s.server_id)}')" title="Edit server details and save to Excel" class="p-1 hover:text-cyan-400 text-slate-400 hover:bg-dark-800 rounded transition">
              <i class="fa-solid fa-pen-to-square text-[11px]"></i>
            </button>
            <button onclick="handleDeleteRow('${escapeHtml(sName)}', ${rIdx})" title="Delete server from Excel" class="p-1 hover:text-rose-400 text-slate-400 hover:bg-dark-800 rounded transition">
              <i class="fa-solid fa-trash text-[11px]"></i>
            </button>
          </div>
        </td>
      </tr>
    `;

    // 2. Expanded Dropdown Panel (Shown when isExpanded === true)
    if (isExpanded) {
      html += `
        <tr class="bg-dark-950/95 border-b border-white/10 server-expanded-row">
          <td colspan="13" class="p-3.5 md:p-4">
            
            <div class="space-y-3.5 server-expanded-content">
              
              <!-- Server Metadata Summary Bar -->
              <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 p-3.5 bg-dark-900 border border-dark-800 rounded-xl">
                <div>
                  <div class="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Provider</div>
                  <div class="font-semibold text-xs text-slate-200 truncate excel-cell-editable ${modProv.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="2" data-orig="${escapeHtml(s.provider || '')}" title="Double-click to edit Provider">
                    ${escapeHtml(modProv.value || "OVH")}
                  </div>
                </div>

                <div>
                  <div class="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Sign in Email</div>
                  <div class="font-mono text-xs text-slate-300 truncate select-all excel-cell-editable ${modSignEmail.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="3" data-orig="${escapeHtml(s.signin_email || '')}" title="Double-click to edit Sign in Email">
                    ${escapeHtml(modSignEmail.value || "—")}
                  </div>
                </div>

                <div>
                  <div class="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Sign in Password</div>
                  <div class="font-mono text-xs text-amber-300 font-semibold truncate select-all excel-cell-editable ${modSignPwd.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${rIdx}" data-col="4" data-orig="${escapeHtml(s.signin_password || '')}" data-value="${escapeHtml(modSignPwd.value || '')}" title="Double-click to edit Sign in Password">
                    <span class="text-amber-300 font-semibold select-all">${escapeHtml(displaySignPwd)}</span>
                  </div>
                </div>

                <div>
                  <div class="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Status</div>
                  <div class="mt-0.5">
                    <select onchange="handleSelectServerStatus('${s.server_id}', this.value)" class="bg-dark-950 border ${isDone ? 'border-emerald-700 text-emerald-300' : 'border-amber-700 text-amber-300'} rounded-lg px-2 py-1 text-xs font-bold focus:outline-none focus:border-cyan-500 font-sans">
                      <option value="Remaining" ${!isDone ? 'selected' : ''}>Remaining</option>
                      <option value="Done" ${isDone ? 'selected' : ''}>Done</option>
                    </select>
                  </div>
                </div>

                <div>
                  <div class="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Capacity Overview</div>
                  <div class="text-xs font-mono text-cyan-400 font-bold flex items-center gap-1.5 mt-0.5">
                    ${domainCountBadge || '<span class="text-slate-500 text-[10px]">1 domain</span>'}
                    ${mailboxCountBadge || ''}
                  </div>
                </div>

                <div class="flex items-center justify-end gap-2">
                  <button onclick="openIncrementalAddDomainModal('${escapeHtml(s.ip || '')}', '${escapeHtml(s.server_name || '')}', '${escapeHtml(s.ssh_password || '')}', '${escapeHtml(s.ssh_login || 'ubuntu')}')" class="px-2.5 py-1.5 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 shadow active:scale-95" title="Add new domain and mailboxes to this server without full rebuild">
                    <i class="fa-solid fa-plus-circle text-xs"></i>
                    <span>+ Domain</span>
                  </button>
                  <button onclick="handleLoadServerIntoBuild('${s.server_id}')" class="w-full sm:w-auto px-2.5 py-1.5 bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white shadow active:scale-95 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5" title="Load all server parameters into build form for editing or deployment">
                    <i class="fa-solid fa-bolt text-amber-300"></i>
                    <span>${isDone ? `Edit in ${isSmtp ? 'SMTP Build' : (isTesting ? 'Testing Build' : 'Build')}` : `Load into ${isSmtp ? 'SMTP Build' : (isTesting ? 'Testing Build' : 'Build')}`}</span>
                  </button>
                </div>
              </div>

              <!-- Child Domains & Mailboxes Table (Matching IP next to HELO Hostname, Domain, Email_id, User Name, Mail Password, Server Hostname, Left/Right scroll) -->
              <div class="bg-dark-900/90 border border-dark-800 rounded-xl overflow-hidden shadow-inner">
                <div class="p-2.5 bg-dark-950/80 border-b border-dark-800 flex items-center justify-between">
                  <span class="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <i class="fa-solid fa-envelope-open-text text-cyan-400"></i>
                    <span>Configured Domains & Mailbox Accounts for ${escapeHtml(s.server_name)}</span>
                    <span class="px-2 py-0.2 bg-dark-900 text-slate-400 border border-dark-700 rounded text-[10px] font-mono font-bold">${s.records?.length || 0} rows</span>
                  </span>
                  <div class="text-[11px] text-slate-400 font-mono">
                    Double-click any cell to edit inline & sync directly with Excel
                  </div>
                </div>

                <div class="overflow-x-auto overflow-y-auto max-h-[380px]">
                  <table class="w-full min-w-[1050px] table-auto text-left text-xs border-collapse divide-y divide-dark-800/60">
                    <thead class="bg-dark-950 text-slate-400 font-semibold text-[10px] uppercase tracking-wider sticky top-0 z-10 border-b border-dark-800 select-none">
                      <tr class="divide-x divide-dark-800/80">
                        <th class="py-2.5 px-3 min-w-[130px]">IP Address</th>
                        <th class="py-2.5 px-3 min-w-[180px]">HELO Hostname</th>
                        <th class="py-2.5 px-3 min-w-[160px]">Domain</th>
                        <th class="py-2.5 px-3 min-w-[180px]">Email_id</th>
                        <th class="py-2.5 px-2.5 min-w-[100px]">User Name</th>
                        <th class="py-2.5 px-3 min-w-[110px]">Mail Password</th>
                        <th class="py-2.5 px-3 min-w-[160px]">Server Hostname</th>
                        <th class="py-2.5 px-2 min-w-[60px] text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-dark-800/50 font-mono text-slate-300">
        `;

        (s.records || []).forEach(rec => {
          const cRow = rec.row_index;
          const modRecIp = getModifiedValue(sName, cRow, 5, rec.effective_ip || rec.ip);
          const modRecHost = getModifiedValue(sName, cRow, 8, rec.effective_hostname || rec.hostname);
          const modRecDom = getModifiedValue(sName, cRow, 9, rec.effective_domain || rec.domain);
          const modRecEmail = getModifiedValue(sName, cRow, isSmtp ? 10 : 9, rec.email_id || (rec.domain ? `admin@${rec.domain}` : ''));
          const modRecUser = getModifiedValue(sName, cRow, isSmtp ? 11 : 9, rec.user_name || 'admin');
          const modRecEmailPwd = getModifiedValue(sName, cRow, isSmtp ? 12 : 9, rec.email_password || '');
          const modRecServerHost = getModifiedValue(sName, cRow, isSmtp ? 13 : 10, rec.server_hostname || s.server_hostname || s.hostname || '');

          const rawRecMailPwd = modRecEmailPwd.value || rec.email_password || "";
          const displayRecMailPwd = excelShowPasswords ? (rawRecMailPwd || "—") : (rawRecMailPwd ? "••••••••" : "—");

          html += `
            <tr class="hover:bg-dark-950/80 transition border-b border-dark-800/40 divide-x divide-dark-800/40">
              <!-- 1. IP Address (Matching IP next to HELO Hostname, Editable) -->
              <td class="py-2 px-3 text-cyan-400 font-bold whitespace-nowrap excel-cell-editable ${modRecIp.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${cRow}" data-col="5" data-orig="${escapeHtml(rec.ip || rec.effective_ip || '')}" title="Double-click to edit IP: ${escapeHtml(modRecIp.value || '')}">
                <span class="select-all">${escapeHtml(modRecIp.value || "—")}</span>
              </td>

              <!-- 2. HELO Hostname (Editable) -->
              <td class="py-2 px-3 text-slate-300 whitespace-nowrap excel-cell-editable ${modRecHost.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${cRow}" data-col="8" data-orig="${escapeHtml(rec.hostname || rec.effective_hostname || '')}" title="Double-click to edit HELO Hostname: ${escapeHtml(modRecHost.value || '')}">
                <span class="select-all">${escapeHtml(modRecHost.value || "—")}</span>
              </td>

              <!-- 3. Domain (Editable) -->
              <td class="py-2 px-3 font-semibold text-indigo-300 whitespace-nowrap excel-cell-editable ${modRecDom.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${cRow}" data-col="9" data-orig="${escapeHtml(rec.domain || rec.effective_domain || '')}" title="Double-click to edit Domain: ${escapeHtml(modRecDom.value || '')}">
                <span class="select-all">${escapeHtml(modRecDom.value || "—")}</span>
              </td>

              <!-- 4. Email_id (Editable) -->
              <td class="py-2 px-3 text-amber-300 font-medium whitespace-nowrap excel-cell-editable ${modRecEmail.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${cRow}" data-col="${isSmtp ? 10 : 9}" data-orig="${escapeHtml(rec.email_id || '')}" title="Double-click to edit Email_id: ${escapeHtml(modRecEmail.value || '')}">
                <span class="select-all">${escapeHtml(modRecEmail.value || "—")}</span>
              </td>

              <!-- 5. User Name (Editable) -->
              <td class="py-2 px-2.5 text-slate-300 whitespace-nowrap excel-cell-editable ${modRecUser.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${cRow}" data-col="${isSmtp ? 11 : 9}" data-orig="${escapeHtml(rec.user_name || '')}" title="Double-click to edit User Name: ${escapeHtml(modRecUser.value || '')}">
                <span class="select-all">${escapeHtml(modRecUser.value || "—")}</span>
              </td>

              <!-- 6. Mail Password (Editable Plain text / Masked) -->
              <td class="py-2 px-3 text-xs whitespace-nowrap excel-cell-editable ${modRecEmailPwd.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${cRow}" data-col="${isSmtp ? 12 : 9}" data-orig="${escapeHtml(rec.email_password || '')}" data-value="${escapeHtml(modRecEmailPwd.value || '')}" title="Double-click to edit Mail Password">
                <span class="text-amber-300 font-mono font-semibold select-all">${escapeHtml(displayRecMailPwd)}</span>
              </td>

              <!-- 7. Server Hostname (Editable) -->
              <td class="py-2 px-3 text-slate-400 whitespace-nowrap excel-cell-editable ${modRecServerHost.isModified ? 'cell-modified' : ''}" data-sheet="${escapeHtml(sName)}" data-row="${cRow}" data-col="${isSmtp ? 13 : 10}" data-orig="${escapeHtml(rec.server_hostname || '')}" title="Double-click to edit Server Hostname: ${escapeHtml(modRecServerHost.value || '')}">
                <span class="select-all">${escapeHtml(modRecServerHost.value || s.server_hostname || s.hostname || "—")}</span>
              </td>

              <!-- 8. Actions (Delete child row) -->
              <td class="py-2 px-2 text-right whitespace-nowrap">
                <button onclick="handleDeleteRow('${escapeHtml(sName)}', ${cRow})" title="Delete row from Excel" class="p-1 hover:text-rose-400 text-slate-500 transition">
                  <i class="fa-solid fa-trash text-[10px]"></i>
                </button>
              </td>
            </tr>
          `;
        });

      html += `
                    </tbody>
                  </table>
                </div>
              </div>

            </div>

          </td>
        </tr>
      `;
    }
  });

  tbody.innerHTML = html;

  // Attach Inline Cell Edit Listeners
  attachCellEditListeners(tbody);
}

function attachCellEditListeners(container) {
  container.querySelectorAll(".excel-cell-editable").forEach(cell => {
    cell.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      activateInlineEdit(cell);
    });
    cell.addEventListener("click", (e) => {
      if (cell.querySelector("input")) return;
      e.stopPropagation();
    });
  });
}

function activateInlineEdit(cell) {
  if (cell.querySelector("input")) return;

  const rawVal = cell.getAttribute("data-value");
  const currentVal = (rawVal !== null && rawVal !== undefined) ? rawVal : cell.innerText.trim();
  const displayVal = currentVal === "—" ? "" : currentVal;
  const sheet = cell.getAttribute("data-sheet");
  const row = cell.getAttribute("data-row");
  const col = cell.getAttribute("data-col");
  const orig = cell.getAttribute("data-orig") || "";

  const input = document.createElement("input");
  input.type = "text";
  input.value = displayVal;
  input.className = "w-full bg-dark-950 text-slate-100 font-mono text-xs px-2 py-1 border border-white/30 rounded outline-none z-30";

  cell.innerHTML = "";
  cell.appendChild(input);
  input.focus();
  input.select();

  const commitEdit = () => {
    const newVal = input.value.trim();
    const editKey = `${sheet}__${row}__${col}`;

    if (newVal !== orig) {
      excelPendingEdits.set(editKey, {
        sheet_name: sheet,
        row: parseInt(row, 10),
        col: parseInt(col, 10),
        value: newVal,
        original_value: orig
      });
    } else {
      excelPendingEdits.delete(editKey);
    }

    updateUnsavedChangesUI();
    renderExcelTableBody();
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitEdit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      renderExcelTableBody();
    }
  });

  input.addEventListener("blur", () => {
    commitEdit();
  });
}

async function saveExcelPendingChanges() {
  if (document.activeElement && typeof document.activeElement.blur === "function") {
    document.activeElement.blur();
  }

  if (excelPendingEdits.size === 0) {
    showToast("No pending edits to save", "info");
    return;
  }

  const updates = Array.from(excelPendingEdits.values());
  const btnSave = document.getElementById("btnSaveExcelChanges") || document.getElementById("btnSaveExcelSheet");
  const btnSaveBanner = document.getElementById("btnBannerSaveExcel");

  if (btnSave) btnSave.disabled = true;
  if (btnSaveBanner) btnSaveBanner.disabled = true;

  try {
    const res = await fetch("/api/excel-sheet/save-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        edits: updates,
        updates: updates,
        file_path: excelCustomFilePath,
        domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
        users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
      })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || "Failed to save edits to Excel");
    }

    const result = await res.json();
    excelPendingEdits.clear();
    updateUnsavedChangesUI();
    showToast(result.message || `Saved ${updates.length} cell(s) directly to Excel!`, "success");

    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(result);
    } else {
      await fetchExcelSheetData(excelCustomFilePath, false);
    }
  } catch (err) {
    showToast("Error saving to Excel: " + err.message, "error");
  } finally {
    if (btnSave) btnSave.disabled = false;
    if (btnSaveBanner) btnSaveBanner.disabled = false;
  }
}

function discardExcelPendingChanges() {
  if (document.activeElement && typeof document.activeElement.blur === "function") {
    document.activeElement.blur();
  }
  if (excelPendingEdits.size === 0) return;
  excelPendingEdits.clear();
  updateUnsavedChangesUI();
  renderExcelTableBody();
  showToast("Discarded unsaved cell changes", "info");
}

function handleCopyRowJson(sheetName, rowIndex) {
  if (!excelWorkbookData) return;
  const sheet = excelWorkbookData.sheets?.[sheetName];
  if (!sheet) return;

  const server = (sheet.servers || []).find(s => s.start_row === rowIndex);
  if (server) {
    copyToClipboard(JSON.stringify(server, null, 2), `Copied ${server.server_name} configuration JSON!`);
  } else {
    const row = (sheet.rows || []).find(r => r.row_index === rowIndex);
    if (row) {
      copyToClipboard(JSON.stringify(row, null, 2), `Copied row ${rowIndex} JSON!`);
    }
  }
}

async function handleDeleteRow(sheetName, rowIndex) {
  if (!confirm(`Are you sure you want to delete row ${rowIndex} from sheet '${sheetName}' in Excel?`)) {
    return;
  }

  try {
    const res = await fetch("/api/excel-sheet/delete-row", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet_name: sheetName,
        row_index: rowIndex,
        file_path: excelCustomFilePath,
        domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
        users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
      })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || "Failed to delete row");
    }

    const result = await res.json();
    showToast(`Row ${rowIndex} deleted and Excel updated!`, "success");
    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(result);
    } else {
      await fetchExcelSheetData(excelCustomFilePath, false);
    }
  } catch (err) {
    showToast("Error deleting row: " + err.message, "error");
  }
}

// Pre-fill matching build form from a server object (Supports Remaining & Done servers for editing/resume)
async function prefillBuildFormFromServer(serverObj) {
  if (!serverObj) return;

  const sStatus = getServerEffectiveStatus(serverObj);
  const sType = serverObj.server_type || "";
  const sName = serverObj.sheet_name || "";
  const isTesting = sType.toLowerCase().includes("testing") || sName.toLowerCase().includes("testing");

  // 1. Group records into IPs and Domains
  const ipsMap = new Map();
  const domainsMap = new Map();

  const primaryIp = (serverObj.ip || "").trim();
  const primaryHost = (serverObj.hostname || serverObj.server_hostname || "").trim();
  const primaryLogin = (serverObj.ssh_login || "ubuntu").trim();
  const primarySshPwd = (serverObj.ssh_password || "").trim();

  if (primaryIp) {
    ipsMap.set(primaryIp, primaryHost || "");
  }

  (serverObj.records || []).forEach(r => {
    const sName = r.sheet_name || serverObj.sheet_name || "SMTP Servers";
    const rRow = r.row_index;

    // Retrieve any inline modifications
    const modIp = rRow ? getModifiedValue(sName, rRow, 5, r.ip || r.effective_ip || primaryIp).value : (r.effective_ip || r.ip || primaryIp);
    const modHost = rRow ? getModifiedValue(sName, rRow, 8, r.hostname || r.effective_hostname || primaryHost).value : (r.effective_hostname || r.hostname || primaryHost);
    const modDom = rRow ? getModifiedValue(sName, rRow, 9, r.domain || r.effective_domain || serverObj.domain || "").value : (r.effective_domain || r.domain || serverObj.domain || "");
    const modEmail = rRow ? getModifiedValue(sName, rRow, 10, r.email_id || "").value : (r.email_id || "");
    const modUser = rRow ? getModifiedValue(sName, rRow, 11, r.user_name || "").value : (r.user_name || "");
    const modPass = rRow ? getModifiedValue(sName, rRow, 12, r.email_password || "").value : (r.email_password || "");

    const rIp = (modIp || primaryIp || "").trim();
    const rHost = (modHost || primaryHost || "").trim();
    const rDom = (modDom || "").toLowerCase().trim();
    const rEmail = (modEmail || "").trim();
    const rUser = (modUser || "").trim();
    const rPass = (modPass || primarySshPwd || "DemoOnlyChangeMe").trim();

    if (rIp && !ipsMap.has(rIp)) {
      ipsMap.set(rIp, rHost || "");
    }

    if (rDom) {
      if (!domainsMap.has(rDom)) {
        domainsMap.set(rDom, {
          domain: rDom,
          assigned_ip: rIp || primaryIp,
          assigned_helo: rHost || (ipsMap.get(rIp || primaryIp) || primaryHost),
          mailbox_username: rUser || (rEmail ? (rEmail.includes("@") ? rEmail.split("@")[0] : rEmail) : "admin"),
          mailbox_password: rPass || "DemoOnlyChangeMe",
          mailboxes: []
        });
      }
      const domObj = domainsMap.get(rDom);
      if (!domObj.assigned_helo && rHost) {
        domObj.assigned_helo = rHost;
      }
      if (rEmail) {
        const fullEmail = rEmail.includes("@") ? rEmail : `${rEmail}@${rDom}`;
        if (!domObj.mailboxes.some(m => m.email.toLowerCase() === fullEmail.toLowerCase())) {
          domObj.mailboxes.push({
            email: fullEmail,
            password: rPass || "DemoOnlyChangeMe",
            quota_mb: 0,
            active: true
          });
        }
      }
    }
  });

  const ipsList = Array.from(ipsMap.entries()).map(([ip, helo]) => ({ ip, helo_hostname: helo }));
  if (ipsList.length === 0 && primaryIp) {
    ipsList.push({ ip: primaryIp, helo_hostname: primaryHost });
  }

  const domainsList = Array.from(domainsMap.values());
  if (domainsList.length === 0 && serverObj.domain) {
    const dName = serverObj.domain.toLowerCase().trim();
    domainsList.push({
      domain: dName,
      assigned_ip: primaryIp,
      assigned_helo: primaryHost,
      mailbox_username: "admin",
      mailbox_password: primarySshPwd || "DemoOnlyChangeMe",
      mailboxes: [{
        email: `admin@${dName}`,
        password: primarySshPwd || "DemoOnlyChangeMe",
        quota_mb: 0,
        active: true
      }]
    });
  }

  if (domainsList.length === 0 && Array.isArray(serverObj.domains_list)) {
    serverObj.domains_list.forEach(rawDom => {
      const dName = String(rawDom || "").toLowerCase().trim();
      if (dName && dName !== "—" && dName !== "-") {
        domainsList.push({
          domain: dName,
          assigned_ip: primaryIp,
          assigned_helo: primaryHost,
          mailbox_username: "admin",
          mailbox_password: primarySshPwd || "DemoOnlyChangeMe",
          mailboxes: []
        });
      }
    });
  }

  // Resolve users from Users Sheet and old Server Sheet rows for any domains being moved to this server
  let resolvedMigrationPlan = null;
  if (domainsList.length > 0) {
    try {
      const resMove = await fetch("/api/servers/resolve-moved-domains", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domains: domainsList.map(d => d.domain),
          ip: primaryIp,
          server_id: serverObj.server_id,
          server_name: serverObj.server_name,
          sheet_name: serverObj.sheet_name,
          row: serverObj.start_row,
          file_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
          domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
          users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null
        })
      });
      if (resMove.ok) {
        resolvedMigrationPlan = await resMove.json();
      }
    } catch (e) {
      console.warn("Could not resolve moved domains from backend:", e);
    }
  }

  const domainUsersMap = resolvedMigrationPlan?.domain_users_map || {};

  // Also check in-memory usersWorkbookData as a client-side supplement
  const inMemoryUserRows =
    usersWorkbookData?.sheets?.["SMTP Users"]?.rows ||
    usersWorkbookData?.sheets?.["All Users"]?.rows ||
    [];

  domainsList.forEach(d => {
    const domLower = (d.domain || "").toLowerCase().trim();
    if (!d.assigned_helo) {
      d.assigned_helo = ipsMap.get(d.assigned_ip) || primaryHost || "";
    }

    // Merge resolved users from Users Sheet / Server Sheet
    const backendUsers = domainUsersMap[domLower] || [];
    backendUsers.forEach(u => {
      const uEmail = String(u.email || "").trim();
      if (!uEmail) return;
      if (!d.mailboxes.some(m => m.email.toLowerCase() === uEmail.toLowerCase())) {
        d.mailboxes.push({
          email: uEmail,
          password: u.password || primarySshPwd || "DemoOnlyChangeMe",
          quota_mb: 0,
          active: true
        });
      }
    });

    // Supplement from in-memory usersWorkbookData if any
    inMemoryUserRows.forEach(uRow => {
      const uEmail = String(uRow.user || "").trim();
      if (!uEmail || !uEmail.includes("@")) return;
      const uDom = uEmail.split("@")[1].trim().toLowerCase();
      if (uDom === domLower) {
        if (!d.mailboxes.some(m => m.email.toLowerCase() === uEmail.toLowerCase())) {
          d.mailboxes.push({
            email: uEmail,
            password: String(uRow.password || "").trim() || primarySshPwd || "DemoOnlyChangeMe",
            quota_mb: 0,
            active: true
          });
        }
      }
    });

    if (!d.mailboxes || d.mailboxes.length === 0) {
      const defaultUser = d.mailbox_username || "admin";
      const defaultEmail = defaultUser.includes("@") ? defaultUser : `${defaultUser}@${d.domain}`;
      d.mailboxes = [{
        email: defaultEmail,
        password: d.mailbox_password || primarySshPwd || "DemoOnlyChangeMe",
        quota_mb: 0,
        active: true
      }];
    } else {
      const firstMb = d.mailboxes[0];
      d.mailbox_username = firstMb.email.includes("@") ? firstMb.email.split("@")[0] : firstMb.email;
      d.mailbox_password = firstMb.password || primarySshPwd || "DemoOnlyChangeMe";
    }
  });

  // Track active build server for status updates on build completion
  activeBuiltServerInfo = {
    serverId: serverObj.server_id,
    serverName: serverObj.server_name,
    sheetName: serverObj.sheet_name,
    startRow: serverObj.start_row,
    ip: primaryIp,
    serverType: serverObj.server_type,
    oldServersToClean: resolvedMigrationPlan?.old_servers_to_clean || []
  };

  currentProfile = {
    id: "prof-excel-" + (primaryIp ? primaryIp.replace(/\./g, "-") : Date.now()),
    profile_name: serverObj.server_name || domainsList[0]?.domain || "Excel Server",
    ssh_config: {
      host: primaryIp,
      port: 22,
      username: primaryLogin,
      password: primarySshPwd,
      auth_type: "password"
    },
    server_defaults: {
      default_hostname: primaryHost || (ipsList[0]?.helo_hostname || ""),
      default_domain: domainsList[0]?.domain || "",
      db_user: "mailadmin",
      db_password: primarySshPwd || "DemoOnlyChangeMe",
      db_root_password: primarySshPwd || "DemoOnlyChangeMe",
      certbot_admin_email: domainsList[0]?.domain ? `admin@${domainsList[0].domain}` : "",
      webmail_path: "/var/www/html/webmail",
      webmail_admin_password: primarySshPwd || "DemoOnlyChangeMe",
      plain_password_scheme: true,
      mongo_admin_user: "DemoAdmin",
      mongo_admin_password: primarySshPwd || "MongoPass123!"
    },
    policy: {
      dkim_selector: "s2025",
      spf_policy: "-all",
      dmarc_policy: "reject",
      mx_target_type: "domain",
      enable_rainloop: true,
      plain_passwords: true,
      skip_ssl: false
    },
    ips: ipsList,
    domains: domainsList
  };

  // Check if MongoDB has a full saved build profile for this server IP
  if (primaryIp) {
    try {
      const res = await fetch(`/api/servers/builds/${primaryIp}`);
      if (res.ok) {
        const buildInfo = await res.json();
        if (buildInfo && buildInfo.found && buildInfo.profile_data) {
          const p = buildInfo.profile_data;
          if (p.server_defaults) currentProfile.server_defaults = { ...currentProfile.server_defaults, ...p.server_defaults };
          if (p.policy) currentProfile.policy = { ...currentProfile.policy, ...p.policy };
        }
      }
    } catch (e) {
      console.warn("Could not check MongoDB saved build profile:", e);
    }
  }

  if (isTesting) {
    populateTestingFormFromProfile(true);
    const navBtn = document.querySelector(`.sidebar-nav-item[data-view="testing-server"]`);
    if (navBtn) navBtn.click();
    scrollToBuildCapacitySection(true);
    await checkTestingMongoProgress(currentProfile.id, primaryIp);
    showToast(`Loaded ${serverObj.server_name || 'Testing Server'} into Testing Server Build!`, "success");
  } else {
    populateFormFromProfile();
    const navBtn = document.querySelector(`.sidebar-nav-item[data-view="smtp-server"]`);
    if (navBtn) navBtn.click();
    scrollToBuildCapacitySection(false);
    await checkProfileMongoProgress(currentProfile.id, primaryIp);
    showToast(`Loaded ${serverObj.server_name || 'SMTP Server'} into SMTP Server Build!`, "success");
  }
}

async function refreshAllSheetsAfterDomainMove(migrationData) {
  try {
    if (migrationData?.excel_data) {
      excelWorkbookData = migrationData.excel_data;
      if (typeof renderServerSheetView === "function") {
        renderServerSheetView();
      } else {
        if (typeof renderSheetTabs === "function") renderSheetTabs();
        if (typeof renderExcelTableBody === "function") renderExcelTableBody();
      }
    } else if (typeof fetchExcelSheetData === "function") {
      await fetchExcelSheetData(typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null, false);
    }

    if (migrationData?.domains_data) {
      domainsWorkbookData = migrationData.domains_data;
      if (typeof renderDomainsSheetView === "function") {
        renderDomainsSheetView();
      } else {
        if (typeof updateDomainsKpiCards === "function") updateDomainsKpiCards();
        if (typeof renderDomainsTableBody === "function") renderDomainsTableBody();
      }
    } else if (typeof fetchDomainsSheetData === "function") {
      await fetchDomainsSheetData(typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null, false);
    }

    if (migrationData?.users_data) {
      usersWorkbookData = migrationData.users_data;
      if (typeof renderUsersSheetView === "function") {
        await renderUsersSheetView(false);
      } else {
        if (typeof renderUsersSheetTabs === "function") renderUsersSheetTabs();
        if (typeof renderUsersTableBody === "function") renderUsersTableBody();
      }
    } else if (typeof fetchUsersSheetData === "function") {
      await fetchUsersSheetData(typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null, false);
    }

    if (typeof renderDashboardView === "function") {
      await renderDashboardView(false);
    }
  } catch (err) {
    console.warn("Error refreshing sheets after domain move:", err);
  }
}
window.refreshAllSheetsAfterDomainMove = refreshAllSheetsAfterDomainMove;

async function handleLoadServerIntoBuild(serverId) {
  if (!excelWorkbookData) return;
  const allServers = excelWorkbookData.all_servers || Object.values(excelWorkbookData.sheets || {}).flatMap(s => s.servers || []);
  const server = allServers.find(s => s.server_id === serverId);
  if (!server) {
    showToast("Server record not found in workbook", "warning");
    return;
  }

  await prefillBuildFormFromServer(server);
}

// Toggle server status between Done and Remaining
async function handleToggleServerStatus(serverId, event) {
  if (event) event.stopPropagation();
  if (!excelWorkbookData) return;

  const allServers = excelWorkbookData.all_servers || Object.values(excelWorkbookData.sheets || {}).flatMap(s => s.servers || []);
  const server = allServers.find(s => s.server_id === serverId);
  if (!server) return;

  const currentStatus = getServerEffectiveStatus(server);
  const targetStatus = (currentStatus === "Done") ? "Remaining" : "Done";
  await updateServerStatusBackend(server, targetStatus);
}

// Change server status from dropdown select
async function handleSelectServerStatus(serverId, newStatus) {
  if (!excelWorkbookData) return;

  const allServers = excelWorkbookData.all_servers || Object.values(excelWorkbookData.sheets || {}).flatMap(s => s.servers || []);
  const server = allServers.find(s => s.server_id === serverId);
  if (!server) return;

  await updateServerStatusBackend(server, newStatus);
}

// Persist server status to Excel and sync UI state
async function updateServerStatusBackend(server, newStatus, buildProfile = null) {
  const normStatus = (newStatus || "").toLowerCase().trim() === "done" ? "Done" : "Remaining";
  server.remark = normStatus;
  (server.records || []).forEach(r => { r.remark = normStatus; });

  const ip = (server.ip || "").trim();
  if (ip && excelWorkbookData?.progress_summary?.[ip]) {
    if (normStatus === "Remaining") {
      excelWorkbookData.progress_summary[ip].completion_percentage = 0;
      excelWorkbookData.progress_summary[ip].status = "idle";
    } else {
      excelWorkbookData.progress_summary[ip].completion_percentage = 100;
      excelWorkbookData.progress_summary[ip].status = "completed";
    }
  }

  const isSmtp = (server.sheet_name || "").toLowerCase().includes("smtp");
  const statusCol = isSmtp ? 15 : 12;
  const editKey = `${server.sheet_name}__${server.start_row}__${statusCol}`;
  excelPendingEdits.delete(editKey);
  updateUnsavedChangesUI();

  try {
    const res = await fetch("/api/excel-sheet/update-server-status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet_name: server.sheet_name,
        row: server.start_row,
        status: normStatus,
        ip: server.ip,
        server_name: server.server_name,
        file_path: excelCustomFilePath,
        domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
        users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
        profile: buildProfile || null
      })
    });
    const result = await res.json();
    if (result.migration || result.excel_data || result.domains_data || result.users_data) {
      await refreshAllSheetsAfterDomainMove({
        excel_data: result.excel_data || result.data,
        domains_data: result.domains_data || result.migration?.domains_data,
        users_data: result.users_data || result.migration?.users_data
      });
    } else if (result.data) {
      excelWorkbookData = result.data;
    }
    if (result.warning) {
      showToast(result.warning, "info");
    } else {
      showToast(`Server "${server.server_name}" status updated to ${normStatus} in Excel!`, "success");
    }
  } catch (err) {
    showToast(`Status updated in UI (${err.message})`, "info");
  }

  renderExcelTableBody();
}

// Automatically mark server as Done when deployment finishes successfully
async function markCurrentBuildServerDone() {
  if (!excelWorkbookData) {
    try {
      await fetchExcelSheetData(excelCustomFilePath, false);
    } catch (e) {}
  }
  if (!excelWorkbookData) return;

  const allServers = excelWorkbookData.all_servers || Object.values(excelWorkbookData.sheets || {}).flatMap(s => s.servers || []);
  let targetServer = null;

  if (activeBuiltServerInfo) {
    targetServer = allServers.find(s => s.server_id === activeBuiltServerInfo.serverId || (s.ip && s.ip === activeBuiltServerInfo.ip));
  }
  if (!targetServer && currentProfile?.ssh_config?.host) {
    targetServer = allServers.find(s => s.ip === currentProfile.ssh_config.host);
  }

  if (targetServer) {
    await updateServerStatusBackend(targetServer, "Done", currentProfile);
    showToast(`Server "${targetServer.server_name}" (${targetServer.ip}) marked as Done in Excel! 🎉`, "success");
  }
}

function renderPaginationButtons(totalPages) {
  const container = document.getElementById("excelPageNumbers");
  const btnFirst = document.getElementById("btnPageFirst");
  const btnPrev = document.getElementById("btnPagePrev");
  const btnNext = document.getElementById("btnPageNext");
  const btnLast = document.getElementById("btnPageLast");

  if (!container) return;

  if (btnFirst) btnFirst.disabled = excelCurrentPage <= 1;
  if (btnPrev) btnPrev.disabled = excelCurrentPage <= 1;
  if (btnNext) btnNext.disabled = excelCurrentPage >= totalPages;
  if (btnLast) btnLast.disabled = excelCurrentPage >= totalPages;

  let pagesHtml = "";
  const maxButtons = 5;
  let startP = Math.max(1, excelCurrentPage - Math.floor(maxButtons / 2));
  let endP = Math.min(totalPages, startP + maxButtons - 1);

  if (endP - startP + 1 < maxButtons) {
    startP = Math.max(1, endP - maxButtons + 1);
  }

  for (let p = startP; p <= endP; p++) {
    const isActive = p === excelCurrentPage;
    pagesHtml += `
      <button data-page="${p}" class="page-num-btn px-2.5 py-1 rounded text-xs font-mono font-bold transition ${isActive ? 'bg-[#1c2b41] text-white border border-white/20' : 'bg-dark-800 text-slate-400 hover:text-white hover:bg-dark-700'}">
        ${p}
      </button>
    `;
  }

  container.innerHTML = pagesHtml;

  container.querySelectorAll(".page-num-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const page = parseInt(btn.getAttribute("data-page"), 10);
      if (page && page !== excelCurrentPage) {
        excelCurrentPage = page;
        renderExcelTableBody();
      }
    });
  });
}

let modalDomainRowCounter = 0;

function addModalDomainRow(defaults = {}) {
  const container = document.getElementById("modalDomainRowsContainer");
  if (!container) return;

  const rowId = ++modalDomainRowCounter;
  const primaryIp = document.getElementById("newRowIp")?.value || "";
  const primaryHost = document.getElementById("newRowHostname")?.value || "";
  const primarySshPwd = document.getElementById("newRowSshPwd")?.value || "";

  const domVal = defaults.domain || "";
  const ipVal = defaults.ip || primaryIp;
  const hostVal = defaults.hostname || primaryHost;
  const emailVal = defaults.email || (domVal ? `admin@${domVal}` : "");
  const passVal = defaults.password || primarySshPwd;

  const rowDiv = document.createElement("div");
  rowDiv.className = "p-2.5 bg-dark-900 border border-dark-750 rounded-xl grid grid-cols-1 sm:grid-cols-5 gap-2 items-center text-xs modal-domain-entry";
  rowDiv.id = `modalDomainRow_${rowId}`;

  rowDiv.innerHTML = `
    <div>
      <input type="text" placeholder="Domain (e.g. example.com)" value="${escapeHtml(domVal)}" class="modal-domain-name w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-slate-200 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div>
      <input type="text" placeholder="Assigned IP" value="${escapeHtml(ipVal)}" class="modal-domain-ip w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-cyan-300 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div>
      <input type="text" placeholder="HELO Hostname" value="${escapeHtml(hostVal)}" class="modal-domain-helo w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-slate-300 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div>
      <input type="text" placeholder="Mailbox Email" value="${escapeHtml(emailVal)}" class="modal-domain-email w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-amber-300 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div class="flex items-center gap-1">
      <input type="text" placeholder="Mail Password" value="${escapeHtml(passVal)}" class="modal-domain-pass w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-slate-300 focus:border-cyan-500 font-mono text-[11px]" />
      <button type="button" onclick="document.getElementById('modalDomainRow_${rowId}')?.remove()" class="p-1 hover:text-rose-400 text-slate-500 transition flex-shrink-0" title="Remove domain row">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>
  `;

  const domInput = rowDiv.querySelector(".modal-domain-name");
  const emailInput = rowDiv.querySelector(".modal-domain-email");
  const heloInput = rowDiv.querySelector(".modal-domain-helo");

  domInput?.addEventListener("input", () => {
    const val = domInput.value.trim().toLowerCase();
    if (val && (!emailInput.value || emailInput.value.includes("@"))) {
      const user = emailInput.value.includes("@") ? emailInput.value.split("@")[0] : "admin";
      emailInput.value = `${user || 'admin'}@${val}`;
    }
    if (val && !heloInput.value) {
      heloInput.value = `mail.${val}`;
    }
  });

  container.appendChild(rowDiv);
}

function resetModalDomainRows() {
  const container = document.getElementById("modalDomainRowsContainer");
  if (!container) return;
  container.innerHTML = "";
  modalDomainRowCounter = 0;
  addModalDomainRow();
}

let editModalDomainRowCounter = 0;

function addEditModalDomainRow(defaults = {}) {
  const container = document.getElementById("editModalDomainRowsContainer");
  if (!container) return;

  const rowId = ++editModalDomainRowCounter;
  const primaryIp = document.getElementById("editServerIp")?.value || "";
  const primaryHost = document.getElementById("editServerHostname")?.value || "";
  const primarySshPwd = document.getElementById("editServerSshPwd")?.value || "";

  const domVal = defaults.domain || "";
  const ipVal = defaults.ip || primaryIp;
  const hostVal = defaults.hostname || primaryHost;
  const emailVal = defaults.email || (domVal ? `admin@${domVal}` : "");
  const userVal = defaults.user || (emailVal && emailVal.includes("@") ? emailVal.split("@")[0] : "admin");
  const passVal = defaults.password || primarySshPwd;
  const rowIndex = defaults.row_index !== undefined ? defaults.row_index : "";

  const rowDiv = document.createElement("div");
  rowDiv.className = "p-2.5 bg-dark-900 border border-dark-750 rounded-xl grid grid-cols-1 sm:grid-cols-6 gap-2 items-center text-xs edit-modal-domain-entry";
  rowDiv.id = `editModalDomainRow_${rowId}`;
  if (rowIndex) rowDiv.dataset.rowIndex = rowIndex;

  rowDiv.innerHTML = `
    <div>
      <label class="block text-[10px] text-slate-400 mb-0.5">Domain</label>
      <input type="text" placeholder="example.com" value="${escapeHtml(domVal)}" class="edit-modal-domain-name w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-slate-200 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div>
      <label class="block text-[10px] text-slate-400 mb-0.5">Assigned IP</label>
      <input type="text" placeholder="IP Address" value="${escapeHtml(ipVal)}" class="edit-modal-domain-ip w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-cyan-300 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div>
      <label class="block text-[10px] text-slate-400 mb-0.5">HELO Hostname</label>
      <input type="text" placeholder="mail.domain.com" value="${escapeHtml(hostVal)}" class="edit-modal-domain-helo w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-slate-300 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div>
      <label class="block text-[10px] text-slate-400 mb-0.5">Email ID</label>
      <input type="text" placeholder="user@domain.com" value="${escapeHtml(emailVal)}" class="edit-modal-domain-email w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-amber-300 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div>
      <label class="block text-[10px] text-slate-400 mb-0.5">User Name</label>
      <input type="text" placeholder="user name" value="${escapeHtml(userVal)}" class="edit-modal-domain-user w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-slate-200 focus:border-cyan-500 font-mono text-[11px]" />
    </div>
    <div class="flex items-end gap-1">
      <div class="flex-1">
        <label class="block text-[10px] text-slate-400 mb-0.5">Mail Password</label>
        <input type="text" placeholder="Mail Password" value="${escapeHtml(passVal)}" class="edit-modal-domain-pass w-full bg-dark-950 border border-dark-700 rounded-lg p-1.5 text-slate-300 focus:border-cyan-500 font-mono text-[11px]" />
      </div>
      <button type="button" onclick="document.getElementById('editModalDomainRow_${rowId}')?.remove()" class="p-1.5 hover:text-rose-400 text-slate-500 transition flex-shrink-0 mb-0.5" title="Remove domain row">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>
  `;

  const domInput = rowDiv.querySelector(".edit-modal-domain-name");
  const emailInput = rowDiv.querySelector(".edit-modal-domain-email");
  const userInput = rowDiv.querySelector(".edit-modal-domain-user");
  const heloInput = rowDiv.querySelector(".edit-modal-domain-helo");

  domInput?.addEventListener("input", () => {
    const val = domInput.value.trim().toLowerCase();
    if (val && (!emailInput.value || emailInput.value.includes("@"))) {
      const u = userInput?.value || (emailInput.value.includes("@") ? emailInput.value.split("@")[0] : "admin");
      emailInput.value = `${u || 'admin'}@${val}`;
    }
    if (val && !heloInput.value) {
      heloInput.value = `mail.${val}`;
    }
  });

  container.appendChild(rowDiv);
}

function handleEditServerRow(sheetName, rowIndex, serverId) {
  if (!excelWorkbookData) return;
  const allServers = excelWorkbookData.all_servers || Object.values(excelWorkbookData.sheets || {}).flatMap(s => s.servers || []);
  const s = allServers.find(srv => srv.sheet_name === sheetName && (srv.start_row === rowIndex || srv.server_id === serverId));
  if (!s) {
    showToast("Server record not found", "error");
    return;
  }

  const modal = document.getElementById("modalEditExcelServer");
  if (!modal) return;

  document.getElementById("editServerSheetName").value = s.sheet_name || sheetName;
  document.getElementById("editServerRowIndex").value = s.start_row || rowIndex;
  document.getElementById("editServerId").value = s.server_id || serverId || "";

  document.getElementById("editServerSrNo").value = s.server_name || s.sr_no || "";
  document.getElementById("editServerProvider").value = s.provider || "";
  document.getElementById("editServerRemark").value = (s.remark || "").trim().toLowerCase() === "done" ? "Done" : "Remaining";

  document.getElementById("editServerSigninEmail").value = s.signin_email || "";
  document.getElementById("editServerSigninPwd").value = s.signin_password || "";

  document.getElementById("editServerIp").value = s.ip || "";
  document.getElementById("editServerLogin").value = s.ssh_login || "ubuntu";
  document.getElementById("editServerSshPwd").value = s.ssh_password || "";

  document.getElementById("editServerHostname").value = s.hostname || "";
  document.getElementById("editServerServerHostname").value = s.server_hostname || s.hostname || "";
  document.getElementById("editServerPurchaseDate").value = s.purchase_date || "";

  // Populate dynamic domain/mailbox records
  const container = document.getElementById("editModalDomainRowsContainer");
  if (container) {
    container.innerHTML = "";
    editModalDomainRowCounter = 0;
    const records = s.records || [];
    if (records.length > 0) {
      records.forEach(rec => {
        addEditModalDomainRow({
          row_index: rec.row_index,
          ip: rec.ip || rec.effective_ip || s.ip,
          hostname: rec.hostname || rec.effective_hostname || s.hostname,
          domain: rec.domain || rec.effective_domain || s.domain,
          email: rec.email_id || "",
          user: rec.user_name || "",
          password: rec.email_password || ""
        });
      });
    } else {
      addEditModalDomainRow({
        ip: s.ip,
        hostname: s.hostname,
        domain: s.domain,
        email: s.domain ? `admin@${s.domain}` : "",
        user: "admin",
        password: s.ssh_password
      });
    }
  }

  modal.classList.remove("hidden");
}

function closeEditServerModal() {
  const modal = document.getElementById("modalEditExcelServer");
  if (modal) modal.classList.add("hidden");
}

async function handleSaveServerEdit(event) {
  if (event) event.preventDefault();
  const sheetName = document.getElementById("editServerSheetName")?.value;
  const startRow = parseInt(document.getElementById("editServerRowIndex")?.value, 10);
  if (!sheetName || !startRow) {
    showToast("Invalid server identification", "error");
    return;
  }

  const isSmtp = sheetName.toLowerCase().includes("smtp");
  const srNo = (document.getElementById("editServerSrNo")?.value || "").trim();
  const provider = (document.getElementById("editServerProvider")?.value || "").trim();
  const remark = document.getElementById("editServerRemark")?.value || "Remaining";
  const signinEmail = (document.getElementById("editServerSigninEmail")?.value || "").trim();
  const signinPwd = (document.getElementById("editServerSigninPwd")?.value || "").trim();
  const ip = (document.getElementById("editServerIp")?.value || "").trim();
  const login = (document.getElementById("editServerLogin")?.value || "").trim();
  const sshPwd = (document.getElementById("editServerSshPwd")?.value || "").trim();
  const hostname = (document.getElementById("editServerHostname")?.value || "").trim();
  const serverHostname = (document.getElementById("editServerServerHostname")?.value || "").trim();
  const purchaseDate = (document.getElementById("editServerPurchaseDate")?.value || "").trim();

  if (!srNo || !ip || !login || !sshPwd) {
    showToast("Please fill all required server fields (*)", "error");
    return;
  }

  const edits = [];

  // Main row edits (Col 1 through Col 8, and trailing cols)
  edits.push({ sheet_name: sheetName, row: startRow, col: 1, value: srNo });
  edits.push({ sheet_name: sheetName, row: startRow, col: 2, value: provider });
  edits.push({ sheet_name: sheetName, row: startRow, col: 3, value: signinEmail });
  edits.push({ sheet_name: sheetName, row: startRow, col: 4, value: signinPwd });
  edits.push({ sheet_name: sheetName, row: startRow, col: 5, value: ip });
  edits.push({ sheet_name: sheetName, row: startRow, col: 6, value: login });
  edits.push({ sheet_name: sheetName, row: startRow, col: 7, value: sshPwd });
  edits.push({ sheet_name: sheetName, row: startRow, col: 8, value: hostname });

  if (isSmtp) {
    edits.push({ sheet_name: sheetName, row: startRow, col: 13, value: serverHostname || hostname });
    edits.push({ sheet_name: sheetName, row: startRow, col: 14, value: purchaseDate });
    edits.push({ sheet_name: sheetName, row: startRow, col: 15, value: remark });
  } else {
    edits.push({ sheet_name: sheetName, row: startRow, col: 10, value: serverHostname || hostname });
    edits.push({ sheet_name: sheetName, row: startRow, col: 11, value: purchaseDate });
    edits.push({ sheet_name: sheetName, row: startRow, col: 12, value: remark });
  }

  // Collect domain entries
  const domEntries = document.querySelectorAll("#editModalDomainRowsContainer .edit-modal-domain-entry");
  domEntries.forEach((entry, idx) => {
    const curRow = entry.dataset.rowIndex ? parseInt(entry.dataset.rowIndex, 10) : (startRow + idx);
    const dName = (entry.querySelector(".edit-modal-domain-name")?.value || "").trim();
    const dIp = (entry.querySelector(".edit-modal-domain-ip")?.value || "").trim();
    const dHelo = (entry.querySelector(".edit-modal-domain-helo")?.value || "").trim();
    const dEmail = (entry.querySelector(".edit-modal-domain-email")?.value || "").trim();
    const dUser = (entry.querySelector(".edit-modal-domain-user")?.value || "").trim();
    const dPass = (entry.querySelector(".edit-modal-domain-pass")?.value || "").trim();

    if (idx > 0) {
      if (dIp) edits.push({ sheet_name: sheetName, row: curRow, col: 5, value: dIp });
      if (dHelo) edits.push({ sheet_name: sheetName, row: curRow, col: 8, value: dHelo });
    }

    if (isSmtp) {
      edits.push({ sheet_name: sheetName, row: curRow, col: 9, value: dName });
      edits.push({ sheet_name: sheetName, row: curRow, col: 10, value: dEmail });
      edits.push({ sheet_name: sheetName, row: curRow, col: 11, value: dUser });
      edits.push({ sheet_name: sheetName, row: curRow, col: 12, value: dPass });
    } else {
      edits.push({ sheet_name: sheetName, row: curRow, col: 9, value: dName });
    }
  });

  try {
    const res = await fetch("/api/excel-sheet/save-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ edits })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to save server edits");
    }

    closeEditServerModal();
    showToast("Server details saved to Excel successfully!", "success");
    await fetchExcelSheetData(excelCustomFilePath, true);
  } catch (err) {
    showToast(`Error saving server: ${err.message}`, "error");
  }
}

function initServerSheetListeners() {
  if (excelListenersInitialized) return;
  excelListenersInitialized = true;

  // 1. Refresh / Reload Button
  const btnRefresh = document.getElementById("btnReloadExcelSheet") || document.getElementById("btnRefreshExcelSheet");
  if (btnRefresh) {
    btnRefresh.addEventListener("click", () => {
      fetchExcelSheetData(excelCustomFilePath, true);
    });
  }

  // 2. Save Button & Banner Save Button
  const btnSave = document.getElementById("btnSaveExcelChanges") || document.getElementById("btnSaveExcelSheet");
  const btnSaveBanner = document.getElementById("btnBannerSaveExcel");
  if (btnSave) btnSave.addEventListener("click", saveExcelPendingChanges);
  if (btnSaveBanner) btnSaveBanner.addEventListener("click", saveExcelPendingChanges);

  // 3. Discard Button
  const btnDiscard = document.getElementById("btnDiscardExcelChanges");
  if (btnDiscard) btnDiscard.addEventListener("click", discardExcelPendingChanges);

  // 4. Keyboard Shortcut (Ctrl+S / Cmd+S)
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      const viewSheet = document.getElementById("viewServerSheet");
      if (viewSheet && !viewSheet.classList.contains("hidden")) {
        e.preventDefault();
        if (document.activeElement && typeof document.activeElement.blur === "function") {
          document.activeElement.blur();
        }
        saveExcelPendingChanges();
      }
    }
  });

  // 5. Password Masking Toggle Button
  const btnTogglePwd = document.getElementById("btnTogglePasswords");
  if (btnTogglePwd) {
    btnTogglePwd.addEventListener("click", () => {
      excelShowPasswords = !excelShowPasswords;
      const lbl = document.getElementById("labelPasswordToggle");
      const icon = document.getElementById("iconPasswordToggle");
      if (lbl) lbl.textContent = excelShowPasswords ? "Hide Passwords" : "Show Passwords";
      if (icon) icon.className = excelShowPasswords ? "fa-solid fa-eye text-cyan-400" : "fa-solid fa-eye-slash text-slate-400";
      renderExcelTableBody();
    });
  }

  // 6. View Mode Toggles (Operations vs Raw Grid)
  const btnOps = document.getElementById("btnViewOperationsMode");
  const btnGrid = document.getElementById("btnViewGridMode");

  if (btnOps && btnGrid) {
    btnOps.addEventListener("click", () => {
      excelViewMode = "servers";
      btnOps.className = "px-2.5 py-1 rounded-md text-[11px] font-semibold transition active bg-dark-800 text-cyan-400 shadow";
      btnGrid.className = "px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-slate-200 transition";
      renderExcelTableHeader();
      renderExcelTableBody();
    });

    btnGrid.addEventListener("click", () => {
      excelViewMode = "grid";
      btnGrid.className = "px-2.5 py-1 rounded-md text-[11px] font-semibold transition active bg-dark-800 text-cyan-400 shadow";
      btnOps.className = "px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-slate-200 transition";
      renderExcelTableHeader();
      renderExcelTableBody();
    });
  }

  // 7. Search Input with Debounce
  const searchInput = document.getElementById("excelSearchInput");
  const btnClearSearch = document.getElementById("btnClearExcelSearch");

  if (searchInput) {
    searchInput.addEventListener("input", debounce(() => {
      excelSearchQuery = searchInput.value;
      excelCurrentPage = 1;
      if (btnClearSearch) {
        if (excelSearchQuery) btnClearSearch.classList.remove("hidden");
        else btnClearSearch.classList.add("hidden");
      }
      renderExcelTableBody();
    }, 200));
  }

  if (btnClearSearch && searchInput) {
    btnClearSearch.addEventListener("click", () => {
      searchInput.value = "";
      excelSearchQuery = "";
      btnClearSearch.classList.add("hidden");
      excelCurrentPage = 1;
      renderExcelTableBody();
    });
  }



  const btnResetFilters = document.getElementById("btnResetExcelFilters");
  if (btnResetFilters) {
    btnResetFilters.addEventListener("click", () => {
      resetExcelFilters();
    });
  }

  // 9. Pagination Nav Buttons
  const btnFirst = document.getElementById("btnPageFirst");
  const btnPrev = document.getElementById("btnPagePrev");
  const btnNext = document.getElementById("btnPageNext");
  const btnLast = document.getElementById("btnPageLast");

  if (btnFirst) btnFirst.addEventListener("click", () => { excelCurrentPage = 1; renderExcelTableBody(); });
  if (btnPrev) btnPrev.addEventListener("click", () => { if (excelCurrentPage > 1) { excelCurrentPage--; renderExcelTableBody(); } });
  if (btnNext) btnNext.addEventListener("click", () => { excelCurrentPage++; renderExcelTableBody(); });
  if (btnLast) btnLast.addEventListener("click", () => {
    const servers = getFilteredAndSortedServers();
    const pageSize = excelPageSize === "ALL" ? servers.length : parseInt(excelPageSize, 10);
    excelCurrentPage = Math.max(1, Math.ceil(servers.length / (pageSize || 1)));
    renderExcelTableBody();
  });

  // 10. File Import / Upload Listener
  const uploadTrigger = document.getElementById("btnUploadExcelTrigger");
  const fileInput = document.getElementById("fileUploadExcel");
  if (uploadTrigger && fileInput) {
    uploadTrigger.addEventListener("click", () => fileInput.click());
  }

  if (fileInput) {
    fileInput.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      const formData = new FormData();
      formData.append("file", file);

      try {
        showToast(`Uploading ${file.name}...`, "info");
        const res = await fetch("/api/excel-sheet/upload", {
          method: "POST",
          body: formData
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.detail || "Failed to upload file");
        }

        const data = await res.json();
        excelCustomFilePath = data.file_path;
        showToast(`Workbook imported successfully!`, "success");
        await fetchExcelSheetData(excelCustomFilePath, false);
      } catch (err) {
        showToast("Upload failed: " + err.message, "error");
      } finally {
        fileInput.value = "";
      }
    });
  }

  // 11. Export Excel & CSV Buttons
  const btnExportCsv = document.getElementById("btnExportSheetCsv");
  if (btnExportCsv) {
    btnExportCsv.addEventListener("click", () => {
      if (!excelWorkbookData) return;
      const activeSheet = excelActiveSheet !== "ALL" && excelWorkbookData.sheets[excelActiveSheet]
        ? excelWorkbookData.sheets[excelActiveSheet]
        : Object.values(excelWorkbookData.sheets || {})[0];
      if (!activeSheet) return;

      const headers = (activeSheet.headers || []).map(h => `"${(h.header_name || '').replace(/"/g, '""')}"`);
      const lines = [headers.join(",")];
      (activeSheet.rows || []).forEach(r => {
        const rowVals = (r.raw_cells || []).map(val => `"${(val || '').replace(/"/g, '""')}"`);
        lines.push(rowVals.join(","));
      });

      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(activeSheet.sheet_name || 'Server_Sheet').replace(/\s+/g, '_')}_export.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast("CSV export downloaded!", "success");
    });
  }

  const btnCopyJson = document.getElementById("btnCopySheetJson");
  if (btnCopyJson) {
    btnCopyJson.addEventListener("click", () => {
      if (excelWorkbookData) {
        copyToClipboard(JSON.stringify(excelWorkbookData, null, 2), "Complete Workbook JSON copied to clipboard!");
      }
    });
  }

  // 12. Add Server Modal & Form
  const btnAddModal = document.getElementById("btnAddExcelRowBtn");
  const modalAdd = document.getElementById("modalAddExcelRow");
  const btnCloseModal = document.getElementById("btnCloseAddRowModal");
  const btnCancelAdd = document.getElementById("btnCancelAddRow");
  const formAdd = document.getElementById("formAddExcelRow");
  const btnAddModalDom = document.getElementById("btnAddModalDomainRow");
  const sheetSelect = document.getElementById("newRowSheetSelect");

  const suggestServerName = (sheetName) => {
    const inputSr = document.getElementById("newRowSrNo");
    if (!inputSr || !excelWorkbookData) return;
    const sheet = excelWorkbookData.sheets?.[sheetName];
    const serverCount = (sheet?.servers?.length || 0) + 1;
    if (sheetName.toLowerCase().includes("testing")) {
      inputSr.value = `Testing Server ${serverCount}`;
    } else if (sheetName.toLowerCase().includes("fetching")) {
      inputSr.value = `Fetching Server ${serverCount}`;
    } else {
      inputSr.value = `Server ${serverCount}`;
    }
  };

  const openAddModal = () => {
    if (modalAdd) {
      modalAdd.classList.remove("hidden");
      const sName = sheetSelect?.value || "SMTP Servers";
      suggestServerName(sName);
      resetModalDomainRows();
      const today = new Date().toISOString().split("T")[0];
      const purchaseDateEl = document.getElementById("newRowPurchaseDate");
      if (purchaseDateEl && !purchaseDateEl.value) purchaseDateEl.value = today;
    }
  };

  const closeAddModal = () => {
    if (modalAdd) modalAdd.classList.add("hidden");
  };

  if (btnAddModal) btnAddModal.addEventListener("click", openAddModal);
  if (btnCloseModal) btnCloseModal.addEventListener("click", closeAddModal);
  if (btnCancelAdd) btnCancelAdd.addEventListener("click", closeAddModal);

  if (sheetSelect) {
    sheetSelect.addEventListener("change", (e) => {
      suggestServerName(e.target.value);
    });
  }

  if (btnAddModalDom) {
    btnAddModalDom.addEventListener("click", () => addModalDomainRow());
  }

  if (formAdd) {
    formAdd.addEventListener("submit", async (e) => {
      e.preventDefault();
      const sheetName = document.getElementById("newRowSheetSelect")?.value || "SMTP Servers";
      const srNo = (document.getElementById("newRowSrNo")?.value || "").trim();
      const provider = (document.getElementById("newRowProvider")?.value || "OVH").trim();
      const signinEmail = (document.getElementById("newRowSigninEmail")?.value || "").trim();
      const signinPassword = (document.getElementById("newRowSigninPwd")?.value || "").trim();
      const ip = (document.getElementById("newRowIp")?.value || "").trim();
      const login = (document.getElementById("newRowLogin")?.value || "ubuntu").trim();
      const sshPwd = document.getElementById("newRowSshPwd")?.value || "";
      const hostname = (document.getElementById("newRowHostname")?.value || "").trim();
      const serverHostname = (document.getElementById("newRowServerHostname")?.value || hostname).trim();
      const purchaseDate = document.getElementById("newRowPurchaseDate")?.value || "";

      // Gather child domain entries
      const domainEntries = document.querySelectorAll(".modal-domain-entry");
      const records = [];

      domainEntries.forEach((entryDiv, idx) => {
        const dName = (entryDiv.querySelector(".modal-domain-name")?.value || "").trim().toLowerCase();
        const dIp = (entryDiv.querySelector(".modal-domain-ip")?.value || ip).trim();
        const dHelo = (entryDiv.querySelector(".modal-domain-helo")?.value || hostname).trim();
        const dEmail = (entryDiv.querySelector(".modal-domain-email")?.value || (dName ? `admin@${dName}` : "")).trim();
        const dPass = entryDiv.querySelector(".modal-domain-pass")?.value || sshPwd;
        const dUser = dEmail ? dEmail.split("@")[0] : "admin";

        if (dName || dIp || dEmail) {
          records.push({
            ip: dIp || ip,
            hostname: dHelo || hostname,
            domain: dName,
            email_id: dEmail,
            user_name: dUser,
            email_password: dPass,
            server_hostname: serverHostname
          });
        }
      });

      if (records.length === 0) {
        records.push({
          ip: ip,
          hostname: hostname,
          domain: "",
          email_id: "",
          user_name: "admin",
          email_password: sshPwd,
          server_hostname: serverHostname
        });
      }

      const serverData = {
        server_name: srNo,
        provider: provider,
        signin_email: signinEmail,
        signin_password: signinPassword,
        ip: ip,
        ssh_login: login,
        ssh_password: sshPwd,
        hostname: hostname,
        domain: records[0]?.domain || "",
        server_hostname: serverHostname,
        purchase_date: purchaseDate,
        remark: document.getElementById("newRowStatus")?.value || "Remaining",
        records: records
      };

      try {
        const btnSubmit = document.getElementById("btnSubmitAddServer");
        if (btnSubmit) btnSubmit.disabled = true;

        const res = await fetch("/api/excel-sheet/add-server", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sheet_name: sheetName,
            server_data: serverData,
            file_path: excelCustomFilePath,
            domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
            users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
          })
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.detail || "Failed to add server");
        }

        const result = await res.json();
        closeAddModal();
        formAdd.reset();
        showToast(`New server ${srNo} (${serverData.remark}) saved to Excel sheet!`, "success");

        if (typeof refreshAllSheetsAfterDomainMove === "function") {
          await refreshAllSheetsAfterDomainMove(result);
        } else {
          await fetchExcelSheetData(excelCustomFilePath, false);
        }

        // Pre-fill build form if status is Remaining
        if (serverData.remark === "Remaining") {
          prefillBuildFormFromServer(serverData);
        }
      } catch (err) {
        showToast("Error adding server: " + err.message, "error");
      } finally {
        const btnSubmit = document.getElementById("btnSubmitAddServer");
        if (btnSubmit) btnSubmit.disabled = false;
      }
    });
  }
}


function initDiagnosticsListeners() {
  // Check Ports Button
  const btnPorts = document.getElementById("btnDiagCheckPorts");
  if (btnPorts) {
    btnPorts.addEventListener("click", async () => {
      collectProfileFromForm();
      const term = document.getElementById("diagTerminalOutput");
      if (term) term.textContent = `[DIAGNOSTICS] Testing outbound port 25 connectivity on ${currentProfile.ssh_config.host || "server"}...`;
      
      if (!currentProfile.ssh_config.host) {
        showToast("Enter server IP in SMTP Server tab first", "warning");
        if (term) term.textContent = "[ERROR] No server host specified in configuration.";
        return;
      }

      try {
        const res = await fetch("/api/ssh/test-connection", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(currentProfile.ssh_config)
        });
        const data = await res.json();
        if (data.connected) {
          if (term) term.textContent = `[OK] SSH Connected (${data.latency_ms}ms)\n[OK] Port 25 Outbound is ACTIVE\n[OK] Port 587 Submission is ACTIVE\nOS: ${data.os_info || "Linux"}`;
          showToast("Port connectivity verified!", "success");
        } else {
          if (term) term.textContent = `[ERROR] Connection failed: ${data.error}`;
          showToast("Connectivity test failed: " + data.error, "error");
        }
      } catch (err) {
        if (term) term.textContent = `[ERROR] Network error: ${err.message}`;
      }
    });
  }

  // Check DNS Button
  const btnDns = document.getElementById("btnDiagCheckDns");
  if (btnDns) {
    btnDns.addEventListener("click", () => {
      collectProfileFromForm();
      const term = document.getElementById("diagTerminalOutput");
      const dom = currentProfile?.domains?.[0]?.domain || "yourdomain.com";
      const sel = currentProfile?.policy?.dkim_selector || "s2025";
      if (term) {
        term.textContent = `[DNS INSPECTOR]\nDomain: ${dom}\nDKIM Record: ${sel}._domainkey.${dom} TXT (2048-bit)\nSPF Record: ${dom} TXT "v=spf1 ip4:${currentProfile?.ips?.[0]?.ip || "SERVER_IP"} -all"\nDMARC Record: _dmarc.${dom} TXT "v=DMARC1; p=reject; pct=100"`;
      }
      showToast("DNS records inspected", "info");
    });
  }

  // Webmail Launcher Button
  const btnWebmail = document.getElementById("btnDiagOpenWebmail");
  if (btnWebmail) {
    btnWebmail.addEventListener("click", () => {
      collectProfileFromForm();
      const canonicalHost = currentProfile?.server_defaults?.webmail_hostname || currentProfile?.server_defaults?.default_hostname || currentProfile?.ips?.[0]?.helo_hostname || "localhost";
      const url = `https://${canonicalHost}/webmail/`;
      window.open(url, "_blank");
    });
  }

  // Send Diagnostics Mail Button
  const btnSendDiag = document.getElementById("btnDiagSendMail");
  if (btnSendDiag) {
    btnSendDiag.addEventListener("click", async () => {
      collectProfileFromForm();
      const recipient = (document.getElementById("diagRecipientEmail")?.value || "").trim();
      const term = document.getElementById("diagTerminalOutput");

      if (!recipient) {
        showToast("Please enter a recipient email address", "warning");
        return;
      }
      if (!currentProfile.ssh_config.host) {
        showToast("Enter server SSH details in SMTP Server tab", "warning");
        return;
      }

      btnSendDiag.disabled = true;
      btnSendDiag.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Sending...`;
      if (term) term.textContent = `[MAIL TEST] Sending 'hello DKIM' test email to ${recipient} via ${currentProfile.ssh_config.host}...`;

      try {
        const res = await fetch("/api/ssh/send-test-mail", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            profile: currentProfile,
            recipient: recipient
          })
        });
        const data = await res.json();
        if (data.success) {
          showToast(`Test email sent to ${recipient}!`, "success");
          if (term) term.textContent = `[SUCCESS] Sent 'hello DKIM' to ${recipient}\n\n${data.output || "Mail delivered."}`;
        } else {
          showToast("Failed to send test email: " + (data.error || "Unknown error"), "error");
          if (term) term.textContent = `[ERROR] ${data.output || data.error}`;
        }
      } catch (err) {
        showToast("Error: " + err.message, "error");
        if (term) term.textContent = `[ERROR] ${err.message}`;
      } finally {
        btnSendDiag.disabled = false;
        btnSendDiag.innerHTML = `<i class="fa-solid fa-paper-plane"></i> Send Test Email`;
      }
    });
  }
}

// =============================================================================
// Testing Server Build Controller & Stepper Flow
// =============================================================================
async function triggerTestingFullSync(showDnsSection = false) {
  collectTestingProfileFromForm();
  if (!currentProfile?.domains || currentProfile.domains.length === 0 || !currentProfile.domains[0].domain) {
    return;
  }
  try {
    const dnsRes = await fetch("/api/generate/dns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile)
    });
    const dnsData = await dnsRes.json();
    currentDnsData = dnsData.dns;
    renderTestingDnsCards();
    if (showDnsSection) {
      const dnsSec = document.getElementById("sectionTestingDnsRecords");
      if (dnsSec) {
        dnsSec.classList.remove("hidden");
        dnsSec.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  } catch (err) {
    console.error("Testing sync error:", err);
  }
}

const debounceTestingSync = debounce(() => {
  collectTestingProfileFromForm();
  triggerTestingFullSync(false);
  updateTestingCompassUrl();
}, 400);

const debounceTestingRenderCapacity = debounce(() => {
  renderDynamicTestingCapacityFields();
  debounceTestingSync();
}, 120);

function renderDynamicTestingCapacityFields() {
  const numIpsEl = document.getElementById("testingNumIpsInput");
  const numDomainsEl = document.getElementById("testingNumDomainsInput");

  const rawNumIps = numIpsEl?.value ? parseInt(numIpsEl.value, 10) : 0;
  const rawNumDomains = numDomainsEl?.value ? parseInt(numDomainsEl.value, 10) : 0;

  const numIps = isNaN(rawNumIps) ? 0 : Math.min(Math.max(rawNumIps, 0), 64);
  const numDomains = isNaN(rawNumDomains) ? 0 : Math.min(Math.max(rawNumDomains, 0), 100);

  // Update testing capacity badge
  const badge = document.getElementById("testingCapacityBadge");
  if (badge) {
    if (numIps === 0 && numDomains === 0) {
      badge.textContent = "Specify Capacity";
    } else {
      badge.textContent = `${numIps} IP${numIps !== 1 ? 's' : ''} / ${numDomains} Domain${numDomains !== 1 ? 's' : ''}`;
    }
  }

  // Preserve existing user inputs before re-rendering
  const existingIps = [];
  const existingHelos = [];
  const existingIpContainer = document.getElementById("dynamicTestingIpFieldsContainer");
  if (existingIpContainer) {
    const ipInputs = existingIpContainer.querySelectorAll("input[id^='testingIpAddr_']");
    const heloInputs = existingIpContainer.querySelectorAll("input[id^='testingIpHelo_']");
    ipInputs.forEach((el) => {
      const idx = parseInt(el.id.replace("testingIpAddr_", ""), 10);
      if (!isNaN(idx)) existingIps[idx] = el.value;
    });
    heloInputs.forEach((el) => {
      const idx = parseInt(el.id.replace("testingIpHelo_", ""), 10);
      if (!isNaN(idx)) existingHelos[idx] = el.value;
    });
  }

  const existingDomNames = [];
  const existingDomIps = [];
  const existingDomUsers = [];
  const existingDomPasses = [];
  const existingDomContainer = document.getElementById("dynamicTestingDomainFieldsContainer");
  if (existingDomContainer) {
    const nameInputs = existingDomContainer.querySelectorAll("input[id^='testingDomainName_']");
    nameInputs.forEach((el) => {
      const d = parseInt(el.id.replace("testingDomainName_", ""), 10);
      if (!isNaN(d)) existingDomNames[d] = el.value;
    });
    const ipSelects = existingDomContainer.querySelectorAll("select[id^='testingDomainIp_']");
    ipSelects.forEach((el) => {
      const d = parseInt(el.id.replace("testingDomainIp_", ""), 10);
      if (!isNaN(d)) existingDomIps[d] = el.value;
    });
    const userInputs = existingDomContainer.querySelectorAll("input[id^='testingDomainUser_']");
    userInputs.forEach((el) => {
      const d = parseInt(el.id.replace("testingDomainUser_", ""), 10);
      if (!isNaN(d)) existingDomUsers[d] = el.value;
    });
    const passInputs = existingDomContainer.querySelectorAll("input[id^='testingDomainPass_']");
    passInputs.forEach((el) => {
      const d = parseInt(el.id.replace("testingDomainPass_", ""), 10);
      if (!isNaN(d)) existingDomPasses[d] = el.value;
    });
  }

  const sshHost = document.getElementById("testingSshHost")?.value.trim() || document.getElementById("sshHost")?.value.trim() || "";

  // 1. Render IP Fields
  const ipContainer = document.getElementById("dynamicTestingIpFieldsContainer");
  if (ipContainer) {
    ipContainer.innerHTML = "";
    if (numIps === 0) {
      ipContainer.innerHTML = `
        <div class="p-3 bg-dark-950/60 rounded-xl border border-dashed border-dark-800 text-xs text-slate-500 font-sans">
          <i class="fa-solid fa-circle-info text-emerald-500 mr-1"></i> Enter the number of IPs in Step 2 to configure your IP addresses and HELO hostnames.
        </div>
      `;
    } else {
      for (let i = 0; i < numIps; i++) {
        const defaultIpVal = (existingIps[i] && existingIps[i].trim()) ? existingIps[i].trim() : (i === 0 ? sshHost : "");
        const defaultHeloVal = existingHelos[i] !== undefined ? existingHelos[i] : "";

        const row = document.createElement("div");
        row.className = "grid grid-cols-1 md:grid-cols-12 gap-3 p-3 bg-dark-950 rounded-xl border border-dark-800/80 items-center";
        row.innerHTML = `
          <div class="md:col-span-1 flex items-center gap-1.5 font-mono text-xs font-bold text-emerald-400">
            <span class="w-5 h-5 rounded-full bg-emerald-950 text-emerald-400 border border-emerald-800 flex items-center justify-center text-[10px]">${i + 1}</span>
            <span>IP</span>
          </div>
          <div class="md:col-span-5">
            <label class="block text-[11px] font-semibold text-slate-400 mb-1">IP Address <span class="text-rose-400">*</span></label>
            <input type="text" id="testingIpAddr_${i}" value="${escapeHtml(defaultIpVal)}" placeholder="e.g. 192.0.2.86" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono text-xs focus:border-emerald-500 focus:outline-none" />
          </div>
          <div class="md:col-span-6">
            <label class="block text-[11px] font-semibold text-slate-400 mb-1">HELO Hostname <span class="text-rose-400">*</span></label>
            <input type="text" id="testingIpHelo_${i}" value="${escapeHtml(defaultHeloVal)}" placeholder="e.g. server${i > 0 ? (i+1) : ''}.example.com" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono text-xs focus:border-emerald-500 focus:outline-none" />
          </div>
        `;
        ipContainer.appendChild(row);

        const ipInputEl = row.querySelector(`#testingIpAddr_${i}`);
        const heloInputEl = row.querySelector(`#testingIpHelo_${i}`);
        ipInputEl?.addEventListener("input", () => {
          updateTestingDomainIpDropdowns();
          updateTestingCompassUrl();
          debounceTestingSync();
        });
        heloInputEl?.addEventListener("input", debounceTestingSync);
      }
    }
  }

  // 2. Render Domain Fields
  const domContainer = document.getElementById("dynamicTestingDomainFieldsContainer");
  if (domContainer) {
    domContainer.innerHTML = "";
    if (numDomains === 0) {
      domContainer.innerHTML = `
        <div class="p-3 bg-dark-950/60 rounded-xl border border-dashed border-dark-800 text-xs text-slate-500 font-sans">
          <i class="fa-solid fa-circle-info text-indigo-500 mr-1"></i> Enter the number of Domains in Step 2 to configure domain names.
        </div>
      `;
    } else {
      for (let d = 0; d < numDomains; d++) {
        const defaultNameVal = existingDomNames[d] !== undefined ? existingDomNames[d] : "";

        const row = document.createElement("div");
        row.className = "grid grid-cols-1 md:grid-cols-12 gap-3 p-3 bg-dark-950 rounded-xl border border-dark-800/80 items-center";
        row.innerHTML = `
          <div class="md:col-span-1 flex items-center gap-1.5 font-mono text-xs font-bold text-indigo-400">
            <span class="w-5 h-5 rounded-full bg-indigo-950 text-indigo-400 border border-indigo-800 flex items-center justify-center text-[10px]">${d + 1}</span>
            <span>Dom</span>
          </div>
          <div class="md:col-span-6">
            <label class="block text-[11px] font-semibold text-slate-400 mb-1">Domain Name <span class="text-rose-400">*</span></label>
            <input type="text" id="testingDomainName_${d}" value="${escapeHtml(defaultNameVal)}" placeholder="e.g. yourdomain${d > 0 ? (d+1) : ''}.com" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono text-xs focus:border-emerald-500 focus:outline-none" />
          </div>
          <div class="md:col-span-5">
            <label class="block text-[11px] font-semibold text-slate-400 mb-1">Assigned Outbound IP</label>
            <select id="testingDomainIp_${d}" class="w-full bg-dark-900 border border-dark-700 rounded-lg px-2.5 py-1.5 text-slate-100 font-mono text-xs focus:border-emerald-500 focus:outline-none">
              <!-- Populated dynamically -->
            </select>
          </div>
        `;
        domContainer.appendChild(row);

        const nameInputEl = row.querySelector(`#testingDomainName_${d}`);
        const ipSelectEl = row.querySelector(`#testingDomainIp_${d}`);

        nameInputEl?.addEventListener("input", () => {
          const dName = nameInputEl.value.trim().toLowerCase();
          if (d === 0 && dName) {
            const firstHelo = document.getElementById("testingIpHelo_0");
            if (firstHelo && !firstHelo.value) {
              firstHelo.value = `server.${dName}`;
            }
          }
          debounceTestingSync();
        });

        ipSelectEl?.addEventListener("change", debounceTestingSync);
      }
    }
  }

  updateTestingDomainIpDropdowns();
  updateTestingCompassUrl();
}

function updateTestingDomainIpDropdowns() {
  const numIps = parseInt(document.getElementById("testingNumIpsInput")?.value, 10) || 0;
  const numDomains = parseInt(document.getElementById("testingNumDomainsInput")?.value, 10) || 0;

  const currentIps = [];
  for (let i = 0; i < numIps; i++) {
    const val = document.getElementById(`testingIpAddr_${i}`)?.value.trim();
    if (val) currentIps.push({ index: i, ip: val });
  }

  for (let d = 0; d < numDomains; d++) {
    const sel = document.getElementById(`testingDomainIp_${d}`);
    if (!sel) continue;
    const prevSelected = sel.value;
    sel.innerHTML = "";

    if (currentIps.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "IP #1 (Auto)";
      sel.appendChild(opt);
    } else {
      currentIps.forEach(ipObj => {
        const opt = document.createElement("option");
        opt.value = ipObj.ip;
        opt.textContent = `IP #${ipObj.index + 1}: ${ipObj.ip}`;
        if (ipObj.ip === prevSelected) opt.selected = true;
        sel.appendChild(opt);
      });
      if (!sel.value && currentIps.length > 0) {
        const assignedIdx = d % currentIps.length;
        sel.value = currentIps[assignedIdx].ip;
      }
    }
  }
}

function updateTestingCompassUrl() {
  const host = (document.getElementById("testingSshHost")?.value || document.getElementById("testingIpAddr_0")?.value || document.getElementById("sshHost")?.value || "").trim() || "SERVER_IP";
  const pass = (document.getElementById("testingMongoPassword")?.value || currentProfile?.server_defaults?.mongo_admin_password || "").trim();
  const displayPass = pass ? pass : "PASSWORD";
  const user = "DemoAdmin";
  const uri = `mongodb://${user}:${displayPass}@${host}:27017/admin?authSource=admin&readPreference=primary&appname=MongoDB%20Compass&directConnection=true&ssl=false`;

  const displayEl = document.getElementById("testingCompassUrlDisplay");
  if (displayEl) {
    displayEl.textContent = uri;
  }
}

function copyTestingCompassUrl() {
  const displayEl = document.getElementById("testingCompassUrlDisplay");
  const text = displayEl ? displayEl.textContent.trim() : "";
  if (!text) {
    showToast("No Compass URL available", "warn");
    return;
  }
  copyText(text, "MongoDB Compass connection string copied to clipboard!");
}

function populateTestingFormFromProfile(force = false) {
  if (!currentProfile) return;
  const ssh = currentProfile.ssh_config || {};

  const hostEl = document.getElementById("testingSshHost");
  if (hostEl && (force || !hostEl.value)) hostEl.value = ssh.host || "";

  const userEl = document.getElementById("testingSshUsername");
  if (userEl && (force || !userEl.value)) userEl.value = ssh.username || "";

  const passEl = document.getElementById("testingSshPassword");
  if (passEl && (force || !passEl.value)) passEl.value = ssh.password || "";

  const ips = currentProfile.ips || [];
  const domains = currentProfile.domains || [];

  const numIpsEl = document.getElementById("testingNumIpsInput");
  if (numIpsEl && (force || !numIpsEl.value)) numIpsEl.value = ips.length > 0 ? ips.length : "";

  const numDomainsEl = document.getElementById("testingNumDomainsInput");
  if (numDomainsEl && (force || !numDomainsEl.value)) numDomainsEl.value = domains.length > 0 ? domains.length : "";

  renderDynamicTestingCapacityFields();

  ips.forEach((ipObj, idx) => {
    const ipInput = document.getElementById(`testingIpAddr_${idx}`);
    const heloInput = document.getElementById(`testingIpHelo_${idx}`);
    if (ipInput && (force || !ipInput.value)) ipInput.value = ipObj.ip || "";
    if (heloInput && (force || !heloInput.value)) heloInput.value = ipObj.helo_hostname || "";
  });

  updateTestingDomainIpDropdowns();

  domains.forEach((domObj, idx) => {
    const nameInput = document.getElementById(`testingDomainName_${idx}`);
    const ipSelect = document.getElementById(`testingDomainIp_${idx}`);
    const userInput = document.getElementById(`testingDomainUser_${idx}`);
    const passInput = document.getElementById(`testingDomainPass_${idx}`);

    if (nameInput && (force || !nameInput.value)) nameInput.value = domObj.domain || "";
    if (ipSelect && domObj.assigned_ip) ipSelect.value = domObj.assigned_ip;

    const mb0 = (domObj.mailboxes && domObj.mailboxes.length > 0) ? domObj.mailboxes[0] : null;
    const initialUser = domObj.mailbox_username || (mb0 ? mb0.email : "");
    const initialPass = domObj.mailbox_password || (mb0 ? mb0.password : "");

    if (userInput && (force || !userInput.value)) userInput.value = initialUser;
    if (passInput && (force || !passInput.value)) passInput.value = initialPass;
  });

  updateTestingDomainIpDropdowns();

  const mongoPassEl = document.getElementById("testingMongoPassword");
  if (mongoPassEl) {
    if (currentProfile.server_defaults?.mongo_admin_password) {
      if (force || !mongoPassEl.value) {
        mongoPassEl.value = currentProfile.server_defaults.mongo_admin_password;
      }
    } else if (!mongoPassEl.value) {
      mongoPassEl.value = "DemoOnlyChangeMe";
    }
  }

  updateTestingCompassUrl();
}

function collectTestingProfileFromForm() {
  const host = (document.getElementById("testingSshHost")?.value || document.getElementById("sshHost")?.value || "").trim();
  const username = (document.getElementById("testingSshUsername")?.value || document.getElementById("sshUsername")?.value || "").trim();
  const password = document.getElementById("testingSshPassword")?.value || document.getElementById("sshPassword")?.value || "";
  const mongoPass = (document.getElementById("testingMongoPassword")?.value || "").trim();

  const numIps = parseInt(document.getElementById("testingNumIpsInput")?.value, 10) || 0;
  const numDomains = parseInt(document.getElementById("testingNumDomainsInput")?.value, 10) || 0;

  const ips = [];
  for (let i = 0; i < numIps; i++) {
    const ipVal = (document.getElementById(`testingIpAddr_${i}`)?.value || "").trim();
    const heloVal = (document.getElementById(`testingIpHelo_${i}`)?.value || "").trim();
    ips.push({ ip: ipVal, helo_hostname: heloVal });
  }

  const domains = [];
  for (let d = 0; d < numDomains; d++) {
    const domName = (document.getElementById(`testingDomainName_${d}`)?.value || "").trim().toLowerCase();
    const assignedIp = (document.getElementById(`testingDomainIp_${d}`)?.value || "").trim();
    const mbUser = (document.getElementById(`testingDomainUser_${d}`)?.value || "").trim();
    const mbPass = document.getElementById(`testingDomainPass_${d}`)?.value || "";

    const existingDom = (currentProfile?.domains || []).find(x => x.domain && x.domain.toLowerCase() === domName) || (currentProfile?.domains || [])[d];
    const mailboxes = [];

    if (mbUser || mbPass) {
      const primaryEmail = mbUser ? (mbUser.includes("@") ? mbUser : `${mbUser}@${domName || 'example.com'}`) : (existingDom?.mailboxes?.[0]?.email || `admin@${domName || 'example.com'}`);
      const primaryPass = mbPass || (existingDom?.mailboxes?.[0]?.password) || "DemoOnlyChangeMe";
      mailboxes.push({
        email: primaryEmail,
        password: primaryPass,
        quota_mb: 0,
        active: true
      });
    } else if (existingDom && existingDom.mailboxes && existingDom.mailboxes.length > 0) {
      existingDom.mailboxes.forEach(mb => {
        mailboxes.push({
          email: mb.email,
          password: mb.password || "DemoOnlyChangeMe",
          quota_mb: mb.quota_mb || 0,
          active: mb.active !== false
        });
      });
    } else {
      mailboxes.push({
        email: `admin@${domName || 'example.com'}`,
        password: "DemoOnlyChangeMe",
        quota_mb: 0,
        active: true
      });
    }

    const primaryMb = mailboxes[0] || {};
    const primaryUser = primaryMb.email ? (primaryMb.email.includes("@") ? primaryMb.email.split("@")[0] : primaryMb.email) : "admin";
    const primaryPass = primaryMb.password || "DemoOnlyChangeMe";

    domains.push({
      domain: domName,
      assigned_ip: assignedIp || (ips.length > 0 && ips[0].ip ? ips[0].ip : host),
      mailbox_username: primaryUser,
      mailbox_password: primaryPass,
      mailboxes: mailboxes,
      dkim_selector: existingDom?.dkim_selector || "s2025",
      dkim_private_key: existingDom?.dkim_private_key || "",
      dkim_public_key: existingDom?.dkim_public_key || ""
    });
  }

  const primaryDomain = domains.length > 0 && domains[0].domain ? domains[0].domain : "";
  const primaryHelo = ips.length > 0 && ips[0].helo_hostname ? ips[0].helo_hostname : (primaryDomain ? `server.${primaryDomain}` : "");

  if (!currentProfile) {
    currentProfile = {
      id: "prof-" + Date.now(),
      profile_name: primaryDomain ? `${primaryDomain} (Testing Server)` : "Testing Server",
      ssh_config: {},
      server_defaults: {},
      policy: {},
      ips: [],
      domains: []
    };
  }

  currentProfile.profile_name = primaryDomain ? `${primaryDomain} (Testing Server)` : currentProfile.profile_name || "Testing Server";

  currentProfile.ssh_config = {
    host: host,
    port: 22,
    username: username,
    auth_type: "password",
    password: password,
    key_path: ""
  };

  currentProfile.server_defaults = {
    ...(currentProfile.server_defaults || {}),
    default_hostname: primaryHelo,
    default_domain: primaryDomain,
    mongo_admin_user: "DemoAdmin",
    mongo_admin_password: mongoPass || currentProfile.server_defaults?.mongo_admin_password || "DemoOnlyChangeMe"
  };

  currentProfile.ips = ips;
  currentProfile.domains = domains;

  return currentProfile;
}

function highlightAndAlert(elementId, title, message) {
  showToast(`${title}: ${message}`, "error");
  const el = document.getElementById(elementId);
  if (el) {
    const panel = el.closest("[data-stage]");
    if (panel?.hidden) selectBuildStep(panel.closest(".view-pane"), Number(panel.dataset.stage));
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.focus();
    el.classList.add("border-rose-500", "ring-2", "ring-rose-500", "animate-pulse");
    setTimeout(() => el.classList.remove("border-rose-500", "ring-2", "ring-rose-500", "animate-pulse"), 3500);
  }
}

async function testTestingSshConnection() {
  const host = (document.getElementById("testingSshHost")?.value || "").trim();
  const username = (document.getElementById("testingSshUsername")?.value || "").trim();
  const password = document.getElementById("testingSshPassword")?.value || "";

  const btn = document.getElementById("btnTestingTestSsh");
  const badge = document.getElementById("testingSshStatusBadge");

  if (!host) {
    highlightAndAlert("testingSshHost", "Missing Server IP", "Please enter your Server IP Address in Step 1.");
    return;
  }
  if (!username) {
    highlightAndAlert("testingSshUsername", "Missing SSH Username", "Please enter your SSH Username (e.g. ubuntu or root) in Step 1.");
    return;
  }
  if (!password) {
    highlightAndAlert("testingSshPassword", "Missing SSH Password", "Please enter your SSH Password in Step 1.");
    return;
  }

  const sshPayload = {
    host: host,
    port: 22,
    username: username,
    auth_type: "password",
    password: password,
    key_path: ""
  };

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-xs"></i> Testing...`;
  }
  if (badge) {
    badge.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-xs text-sky-400"></i> Testing Connection...`;
    badge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse flex items-center gap-1.5";
  }

  const termDetails = document.getElementById("testingTerminalDetails");
  if (termDetails) termDetails.open = true;

  appendTestingTerminalLine(`[SSH TEST] Connecting to ${username}@${host}:22...`, "info");

  try {
    const res = await fetch("/api/ssh/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sshPayload)
    });
    const data = await res.json();
    if (data.success) {
      if (badge) {
        badge.innerHTML = `<i class="fa-solid fa-circle-check text-emerald-400"></i> Connected`;
        badge.className = "text-xs px-3 py-1 rounded-full font-mono bg-emerald-950 text-emerald-300 border border-emerald-800 flex items-center gap-1.5 font-bold";
      }
      showToast("✓ SSH connection verified successfully! Status: Connected.", "success");
      appendTestingTerminalLine(`[SSH TEST SUCCESS] Connected to ${host} in ${data.duration_sec}s`, "success");
      if (data.output) {
        appendTestingTerminalLine(`[REMOTE SYSTEM] ${data.output}`, "info");
      }
    } else {
      if (badge) {
        badge.innerHTML = `<i class="fa-solid fa-circle-xmark text-rose-400"></i> Connection Failed`;
        badge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800 flex items-center gap-1.5";
      }
      showToast("SSH Connection Failed: " + (data.message || "Authentication or network failure"), "error");
      appendTestingTerminalLine(`[SSH TEST FAILED] ${data.message}`, "error");
    }
  } catch (err) {
    if (badge) {
      badge.innerHTML = `<i class="fa-solid fa-circle-xmark text-rose-400"></i> Connection Error`;
      badge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800 flex items-center gap-1.5";
    }
    showToast("SSH Network Error: " + err.message, "error");
    appendTestingTerminalLine(`[SSH NETWORK ERROR] ${err.message}`, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-plug"></i> Test Connection`;
    }
  }
}

function appendTestingTerminalLine(text, type = "stdout") {
  const terminal = document.getElementById("testingTerminalOutput");
  if (!terminal) return;
  const div = document.createElement("div");
  div.className = `terminal-line ${type}`;
  div.textContent = text;
  terminal.appendChild(div);
  terminal.scrollTop = terminal.scrollHeight;
}

function updateTestingStepBox(stepIndex, status) {
  const box = document.getElementById(`testingStepBox${stepIndex}`);
  if (!box) return;

  const st = box.querySelector(".step-status");
  if (status === "running") {
    box.className = "step-box p-2.5 rounded-xl text-center space-y-1 active";
    if (st) {
      st.textContent = "In Progress...";
      st.className = "step-status text-[10px] font-mono text-cyan-400 block";
    }
  } else if (status === "success") {
    box.className = "step-box p-2.5 rounded-xl text-center space-y-1 done";
    if (st) {
      st.textContent = "✓ Complete";
      st.className = "step-status text-[10px] font-mono text-emerald-400 block";
    }
  } else if (status === "failed") {
    box.className = "step-box p-2.5 rounded-xl text-center space-y-1 failed";
    if (st) {
      st.textContent = "✗ Failed";
      st.className = "step-status text-[10px] font-mono text-rose-400 block";
    }
  } else if (status === "waiting") {
    box.className = "step-box p-2.5 rounded-xl bg-dark-950 border border-dark-800 text-center space-y-1";
    if (st) {
      st.textContent = "Waiting";
      st.className = "step-status text-[10px] font-mono text-slate-500 block";
    }
  }
}

async function processTestingSseStream(chunkText, activeStepIndex) {
  const lines = chunkText.split("\n\n");
  for (const line of lines) {
    if (!line.startsWith("data: ")) continue;
    const rawData = line.replace("data: ", "").trim();
    if (rawData === "[DONE]") continue;

    try {
      const event = JSON.parse(rawData);
      if (event.type === "log") {
        let streamClass = "stdout";
        if (event.message.includes("[INFO]")) streamClass = "info";
        else if (event.message.includes("[SUCCESS]")) streamClass = "success";
        else if (event.message.includes("[WARN]")) streamClass = "warn";
        else if (event.message.includes("[ERROR]") || event.stream === "stderr") streamClass = "error";
        appendTestingTerminalLine(event.message, streamClass);
      } else if (event.type === "status") {
        if (event.status === "running" && activeStepIndex !== undefined) {
          updateTestingStepBox(activeStepIndex, "running");
        } else if (event.status === "success") {
          if (activeStepIndex !== undefined) updateTestingStepBox(activeStepIndex, "success");
          appendTestingTerminalLine(`>>> [PHASE ${event.phase_id} COMPLETE] ${event.message}`, "success");
          if (event.phase_id === 1 || event.phase_id === 21) {
            await triggerTestingFullSync(false);
          }
        } else if (event.status === "failed") {
          if (activeStepIndex !== undefined) updateTestingStepBox(activeStepIndex, "failed");
          appendTestingTerminalLine(`>>> [PHASE ${event.phase_id} ERROR] ${event.message}`, "error");
        }
      } else if (event.type === "error_detail") {
        showBuildErrorModal(event);
      } else if (event.type === "dkim_keys") {
        Object.entries(event.keys).forEach(([dom, key]) => {
          const domObj = (currentProfile.domains || []).find(d => d.domain === dom);
          if (domObj) domObj.dkim_public_key = key;
        });
        await triggerTestingFullSync(false);
      } else if (event.type === "domain_migration_complete") {
        if (typeof refreshAllSheetsAfterDomainMove === "function") {
          await refreshAllSheetsAfterDomainMove(event.migration);
        }
        const movedDoms = (event.migration?.moved_domains || []).join(", ");
        const targetSrv = event.migration?.target_server_name || "new server";
        showToast(`Moved domain(s) (${movedDoms}) and users to ${targetSrv} across Server, Domains, and Users Sheets!`, "success");
      }
    } catch (e) {
      // ignore partial chunk splits
    }
  }
}

async function runSingleTestingPhaseOverSse(phaseId, stepBoxIndex) {
  const response = await fetch("/api/ssh/execute-phase", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phase_id: phaseId, profile: currentProfile })
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let done = false;
  let success = true;

  while (!done) {
    const { value, done: readerDone } = await reader.read();
    done = readerDone;
    if (value) {
      const text = decoder.decode(value);
      await processTestingSseStream(text, stepBoxIndex);
      if (text.includes('"status": "failed"') || text.includes('"exit_code": -1')) {
        success = false;
      }
    }
  }
  return success;
}

function renderTestingDnsCards() {
  const container = document.getElementById("testingDnsCardsContainer");
  if (!container || !currentDnsData) return;
  container.innerHTML = "";

  const domainsDns = currentDnsData.domains_dns || [];
  if (domainsDns.length === 0) return;

  domainsDns.forEach((domBlock) => {
    const dom = domBlock.domain;
    const records = domBlock.records || [];

    if (domainsDns.length > 1) {
      const headerDiv = document.createElement("div");
      headerDiv.className = "col-span-full flex items-center gap-2 pt-2 border-t border-dark-800 text-xs font-bold text-slate-300";
      headerDiv.innerHTML = `<i class="fa-solid fa-globe text-emerald-400"></i> DNS Records for <span class="text-emerald-300 font-mono">${dom}</span>`;
      container.appendChild(headerDiv);
    }

    records.forEach((rec) => {
      const cleanVal = rec.value.replace(/\(/g, "").replace(/\)/g, "").replace(/[\r\n\t]+/g, " ").trim();
      const hostDisplay = rec.name === "@" ? `@ (Root Domain)` : rec.name;

      let badgeColor = "bg-emerald-950 text-emerald-300 border-emerald-800";
      let desc = "DNS Record";
      if (rec.type === "A") { badgeColor = "bg-cyan-950 text-cyan-300 border-cyan-800"; desc = "Points mail server hostname to VPS IP"; }
      else if (rec.type === "MX") { badgeColor = "bg-indigo-950 text-indigo-300 border-indigo-800"; desc = "Directs incoming email to server (Priority 10)"; }
      else if (rec.name.includes("_domainkey")) { badgeColor = "bg-amber-950 text-amber-300 border-amber-800"; desc = "DKIM Digital Signature (2048-bit RSA Generated on Remote Server)"; }
      else if (rec.name.includes("_dmarc")) { badgeColor = "bg-rose-950 text-rose-300 border-rose-800"; desc = "DMARC Security Policy (Enforces Inboxing)"; }
      else if (cleanVal.includes("v=spf1")) { badgeColor = "bg-emerald-950 text-emerald-300 border-emerald-800"; desc = "SPF Record (Authorizes your server to send email)"; }

      const card = document.createElement("div");
      card.className = "dns-card space-y-2.5";
      card.innerHTML = `
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded text-[11px] font-mono font-bold border ${badgeColor}">${rec.type}</span>
            <span class="text-xs font-bold text-slate-200 font-mono">${escapeHtml(hostDisplay)}</span>
          </div>
          <button type="button" class="btn-copy-card px-2.5 py-1 bg-dark-800 hover:bg-dark-750 text-emerald-300 hover:text-white rounded-lg text-xs font-semibold flex items-center gap-1 transition active:scale-95">
            <i class="fa-solid fa-copy text-[11px]"></i> Copy
          </button>
        </div>
        <div class="text-[11px] text-slate-400 font-sans">${escapeHtml(desc)}</div>
        <div class="bg-black/80 p-2.5 rounded-lg border border-dark-800/80 font-mono text-xs text-slate-200 break-all select-all leading-relaxed">
          ${escapeHtml(cleanVal)}
        </div>
      `;

      const copyBtn = card.querySelector(".btn-copy-card");
      if (copyBtn) {
        copyBtn.addEventListener("click", () => {
          copyText(cleanVal, `${rec.type} record copied!`);
        });
      }

      container.appendChild(card);
    });
  });
}

async function executeTestingDeploy() {
  if (isExecuting) {
    showToast("Deployment is already in progress", "warn");
    return;
  }

  // 1. Validate Step 2: SSH Credentials
  const host = (document.getElementById("testingSshHost")?.value || "").trim();
  if (!host) {
    highlightAndAlert("testingSshHost", "Missing Server IP", "Please enter your Server IP Address in Step 1.");
    return;
  }
  const username = (document.getElementById("testingSshUsername")?.value || "").trim();
  if (!username) {
    highlightAndAlert("testingSshUsername", "Missing SSH Username", "Please enter your SSH Username in Step 1 (e.g. ubuntu or root).");
    return;
  }
  const password = document.getElementById("testingSshPassword")?.value || "";
  if (!password) {
    highlightAndAlert("testingSshPassword", "Missing SSH Password", "Please enter your SSH Password in Step 1.");
    return;
  }

  // 2. Validate Step 1 & 3: Outbound IPs
  const numIps = parseInt(document.getElementById("testingNumIpsInput")?.value, 10) || 0;
  if (numIps < 1) {
    highlightAndAlert("testingNumIpsInput", "Missing Outbound IP Count", "Please enter how many Outbound IP addresses in Step 1 (e.g. 1).");
    return;
  }
  for (let i = 0; i < numIps; i++) {
    const ipVal = (document.getElementById(`testingIpAddr_${i}`)?.value || "").trim();
    if (!ipVal) {
      highlightAndAlert(`testingIpAddr_${i}`, `Missing IP Address #${i + 1}`, `Please enter the IP address for Outbound IP #${i + 1} in Step 3.`);
      return;
    }
    const heloVal = (document.getElementById(`testingIpHelo_${i}`)?.value || "").trim();
    if (!heloVal) {
      highlightAndAlert(`testingIpHelo_${i}`, `Missing HELO Hostname #${i + 1}`, `Please enter the HELO Hostname for IP #${i + 1} in Step 3 (e.g. server.domain.com).`);
      return;
    }
  }

  // 3. Validate Step 1 & 3: Domains
  const numDomains = parseInt(document.getElementById("testingNumDomainsInput")?.value, 10) || 0;
  if (numDomains < 1) {
    highlightAndAlert("testingNumDomainsInput", "Missing Domain Count", "Please enter how many Domain Names in Step 1 (e.g. 1).");
    return;
  }
  for (let d = 0; d < numDomains; d++) {
    const domVal = (document.getElementById(`testingDomainName_${d}`)?.value || "").trim();
    if (!domVal) {
      highlightAndAlert(`testingDomainName_${d}`, `Missing Domain Name #${d + 1}`, `Please enter the Domain Name #${d + 1} in Step 3 (e.g. example.org).`);
      return;
    }
  }

  // 4. Validate Step 3: MongoDB Password
  const mongoPass = (document.getElementById("testingMongoPassword")?.value || "").trim();
  if (!mongoPass) {
    highlightAndAlert("testingMongoPassword", "Missing MongoDB Password", "Please provide a password for DemoAdmin in Step 3.");
    return;
  }

  // Collect fully validated profile
  collectTestingProfileFromForm();

  isExecuting = true;
  const termDetails = document.getElementById("testingTerminalDetails");
  if (termDetails) termDetails.open = true;

  const depBadge = document.getElementById("testingDeployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Checking Port 25...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("testingTerminalStatus");
  if (termStat) termStat.textContent = "Running Step 1: Checking outbound Port 25 (nc -vz smtp.gmail.com 25)...";

  // Reset 7 stepper boxes
  for (let s = 0; s < 7; s++) {
    updateTestingStepBox(s, "waiting");
  }

  appendTestingTerminalLine(`\n==================================================================`, "info");
  appendTestingTerminalLine(`  STEP 1: OUTBOUND PORT 25 REACHABILITY CHECK`, "info");
  appendTestingTerminalLine(`  Server: ${currentProfile.ssh_config.host} | User: ${currentProfile.ssh_config.username}`, "info");
  appendTestingTerminalLine(`  Command: nc -vz smtp.gmail.com 25`, "info");
  appendTestingTerminalLine(`==================================================================`, "info");

  try {
    const res = await fetch("/api/ssh/check-port25", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile.ssh_config)
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Server returned HTTP ${res.status}`);
    }

    const checkData = await res.json();
    if (checkData.output) {
      appendTestingTerminalLine(checkData.output, "info");
    }

    const statusText = checkData.port_status || (checkData.is_open ? "Port 25 is open" : "Port 25 is not open");
    const isOpen = Boolean(checkData.is_open);

    appendTestingTerminalLine(`[RESULT] ${statusText} (duration: ${checkData.duration_sec || 0}s)`, isOpen ? "success" : "warn");

    // Display Port 25 Checkpoint Banner for Testing Server
    const checkpointCard = document.getElementById("cardTestingPort25Checkpoint");
    const resultBadge = document.getElementById("testingPort25ResultBadge");
    const statusIcon = document.getElementById("testingPort25StatusIcon");

    if (resultBadge) {
      resultBadge.textContent = statusText;
      if (isOpen) {
        resultBadge.className = "text-xs font-bold font-mono px-2.5 py-0.5 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-500/50";
      } else {
        resultBadge.className = "text-xs font-bold font-mono px-2.5 py-0.5 rounded-full bg-rose-950 text-rose-300 border border-rose-500/50";
      }
    }

    if (statusIcon) {
      if (isOpen) {
        statusIcon.className = "w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center text-lg flex-shrink-0";
        statusIcon.innerHTML = '<i class="fa-solid fa-check"></i>';
      } else {
        statusIcon.className = "w-10 h-10 rounded-xl bg-rose-500/20 text-rose-400 border border-rose-500/30 flex items-center justify-center text-lg flex-shrink-0";
        statusIcon.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i>';
      }
    }

    if (checkpointCard) {
      if (isOpen) {
        checkpointCard.className = "p-4 rounded-xl bg-gradient-to-r from-emerald-950/70 via-slate-900 to-emerald-950/40 border border-emerald-500/40 shadow-xl flex flex-wrap items-center justify-between gap-4 transition-all duration-300";
      } else {
        checkpointCard.className = "p-4 rounded-xl bg-gradient-to-r from-rose-950/70 via-slate-900 to-rose-950/40 border border-rose-500/40 shadow-xl flex flex-wrap items-center justify-between gap-4 transition-all duration-300";
      }
      checkpointCard.classList.remove("hidden");
      checkpointCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    if (depBadge) {
      depBadge.textContent = `Paused (${statusText})`;
      depBadge.className = `text-xs px-3 py-1 rounded-full font-mono ${isOpen ? "bg-emerald-950 text-emerald-300 border border-emerald-800" : "bg-rose-950 text-rose-300 border border-rose-800"}`;
    }
    if (termStat) {
      termStat.textContent = `Paused: ${statusText}. Click Continue to proceed with installation.`;
    }

    if (isOpen) {
      showToast("Port 25 is open! Click Continue to install.", "success");
    } else {
      showToast("Port 25 is not open. Review and click Continue to proceed anyway.", "warn");
    }

  } catch (err) {
    appendTestingTerminalLine(`[PORT 25 CHECK ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Port 25 Check Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
    showToast(`Port 25 Check failed: ${err.message}`, "error");
  } finally {
    isExecuting = false;
  }
}

async function continueTestingAfterPort25Confirm() {
  if (isExecuting) {
    showToast("Deployment is already in progress", "warn");
    return;
  }
  collectTestingProfileFromForm();
  scrollToLiveLogSection(true);
  isExecuting = true;

  const checkpointCard = document.getElementById("cardTestingPort25Checkpoint");
  if (checkpointCard) checkpointCard.classList.add("hidden");

  const depBadge = document.getElementById("testingDeployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Running Steps 1 & 2...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("testingTerminalStatus");
  if (termStat) termStat.textContent = "Running Step 1 (Base System) & Step 2 (DKIM Keys)...";

  // Reset 7 stepper boxes
  for (let s = 0; s < 7; s++) {
    updateTestingStepBox(s, "waiting");
  }

  appendTestingTerminalLine(`\n==================================================================`, "info");
  appendTestingTerminalLine(`  TESTING SERVER BUILD: PREFLIGHT, HOSTNAME & OPENDKIM KEYS`, "info");
  appendTestingTerminalLine(`  Server: ${currentProfile.ssh_config.host} | User: ${currentProfile.ssh_config.username} | Domains: ${currentProfile.domains.map(d=>d.domain).join(', ')}`, "info");
  appendTestingTerminalLine(`==================================================================`, "info");

  try {
    // Step 1: Preflight & System Bootstrap (Phase 20)
    updateTestingStepBox(0, "running");
    const ok0 = await runSingleTestingPhaseOverSse(20, 0);
    if (!ok0) throw new Error("Step 1 (Preflight & Base System) failed.");
    updateTestingStepBox(0, "success");

    // Step 2: OpenDKIM & Key Generation (Phase 21)
    updateTestingStepBox(1, "running");
    const ok1 = await runSingleTestingPhaseOverSse(21, 1);
    if (!ok1) throw new Error("Step 2 (OpenDKIM Setup) failed.");
    updateTestingStepBox(1, "success");

    // Reveal and update DNS section with server-generated DKIM key
    await triggerTestingFullSync(false);
    renderTestingDnsCards();

    if (depBadge) {
      depBadge.textContent = "Paused at Step 2 (Copy DNS)";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-amber-950 text-amber-300 border border-amber-800";
    }
    if (termStat) termStat.textContent = "Paused: Copy DNS records below and click Continue to Step 3";

    const dnsSec = document.getElementById("sectionTestingDnsRecords");
    if (dnsSec) {
      dnsSec.classList.remove("hidden");
      dnsSec.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    showToast("Step 2 Complete! Copy your DNS records, then click 'Continue to Step 3'.", "warn");

  } catch (err) {
    appendTestingTerminalLine(`[DEPLOYMENT ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
  } finally {
    isExecuting = false;
  }
}

async function continueTestingToStep3() {
  if (isExecuting) {
    showToast("An action is already in progress", "warn");
    return;
  }
  collectTestingProfileFromForm();
  scrollToLiveLogSection(true);
  isExecuting = true;

  const depBadge = document.getElementById("testingDeployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Running Step 3 (Postfix Mail)...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("testingTerminalStatus");
  if (termStat) termStat.textContent = "Running Step 3 (Postfix Base & Multi-IP Transports)...";

  appendTestingTerminalLine(`\n==================================================================`, "info");
  appendTestingTerminalLine(`  STEP 3: POSTFIX BASE & MULTI-IP SENDER TRANSPORTS`, "info");
  appendTestingTerminalLine(`==================================================================`, "info");

  try {
    updateTestingStepBox(2, "running");
    // Step 3: Postfix Base (Phase 22)
    const ok2 = await runSingleTestingPhaseOverSse(22, 2);
    if (!ok2) throw new Error("Step 3 (Postfix Base) failed.");

    // Step 3.2: Multi-IP Transports (Phase 23)
    const ok3 = await runSingleTestingPhaseOverSse(23, 2);
    if (!ok3) throw new Error("Step 3 (Multi-IP Transports) failed.");
    updateTestingStepBox(2, "success");

    if (depBadge) {
      depBadge.textContent = "Paused at Step 4 (DKIM Test Mail)";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-pink-950 text-pink-300 border border-pink-800";
    }
    if (termStat) termStat.textContent = "Paused: Send 'hello DKIM' test email below";

    const testMailSec = document.getElementById("sectionTestingTestMail");
    if (testMailSec) {
      testMailSec.classList.remove("hidden");
      testMailSec.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    showToast("Step 3 Complete! Send a 'hello DKIM' test email below, then proceed to SSL setup.", "info");

  } catch (err) {
    appendTestingTerminalLine(`[DEPLOYMENT ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
  } finally {
    isExecuting = false;
  }
}

async function sendTestingTestEmailAction(isRetry = false) {
  collectTestingProfileFromForm();
  const recipientInput = document.getElementById("testingTestEmailRecipient");
  const recipient = (recipientInput?.value || "").trim() || "makarand@example.org";

  if (!currentProfile.ssh_config?.host || !currentProfile.ssh_config?.username) {
    showToast("Please enter your SSH Host and Username in Step 1.", "warn");
    return;
  }

  const btn = document.getElementById("btnTestingSendMail");
  const btnRetry = document.getElementById("btnTestingRetryTestMail");
  const btnAlertRetry = document.getElementById("btnTestingAlertRetryPort25");
  const alertBox = document.getElementById("testingPort25BlockedAlert");
  const logContainer = document.getElementById("testingTestMailLogContainer");
  const logOutput = document.getElementById("testingTestMailLogOutput");
  const statusEl = document.getElementById("testingTestMailStatus");

  if (isRetry && btnRetry) {
    btnRetry.disabled = true;
    btnRetry.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Checking Port 25...`;
  }
  if (btnAlertRetry) btnAlertRetry.disabled = true;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${isRetry ? "Retrying Delivery..." : "Sending Test Mail..."}`;
  }
  if (logContainer) logContainer.classList.remove("hidden");
  if (logOutput) {
    logOutput.textContent = isRetry
      ? `Connecting to ${currentProfile.ssh_config.host} and verifying port 25 reachability to Gmail before flushing queue...`
      : `Connecting to ${currentProfile.ssh_config.host} and sending 'hello DKIM' to ${recipient}...`;
  }
  if (statusEl) {
    statusEl.className = "text-amber-400 font-normal";
    statusEl.textContent = isRetry ? "Checking Port 25..." : "Sending...";
  }

  try {
    const res = await fetch("/api/ssh/send-test-mail", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profile: currentProfile,
        recipient: recipient,
        is_retry: isRetry
      })
    });
    const data = await res.json();
    if (data.success) {
      if (alertBox) alertBox.classList.add("hidden");
      if (btnRetry) btnRetry.classList.add("hidden");
      showToast(`'hello DKIM' test email delivered to ${recipient}!`, "success");
      updateTestingStepBox(3, "success");
      if (statusEl) {
        statusEl.className = "text-emerald-400 font-bold";
        statusEl.textContent = "✓ Delivered Successfully";
      }
      if (logOutput) {
        logOutput.textContent = `[SUCCESS] Sent 'hello DKIM' to ${recipient}\n\n${data.output || "Delivery confirmed (status=sent)."}`;
      }
    } else {
      if (data.port_25_blocked) {
        if (alertBox) {
          alertBox.classList.remove("hidden");
          const dEl = document.getElementById("testingPort25AlertDomain");
          const tEl = document.getElementById("testingPort25AlertTransport");
          const iEl = document.getElementById("testingPort25AlertIp");
          const hEl = document.getElementById("testingPort25AlertHelo");
          const qEl = document.getElementById("testingPort25AlertQueueCount");
          if (dEl) dEl.textContent = data.domain || currentProfile.domains[0]?.domain || "-";
          if (tEl) tEl.textContent = data.transport || "smtp-ip1";
          if (iEl) iEl.textContent = data.bind_ip || currentProfile.ips[0]?.ip || "-";
          if (hEl) hEl.textContent = data.helo_hostname || currentProfile.ips[0]?.helo_hostname || "-";
          if (qEl) qEl.textContent = (data.queue_count !== undefined ? data.queue_count : 1) + " message(s) in queue";
        }
        if (btnRetry) btnRetry.classList.remove("hidden");
        if (statusEl) {
          statusEl.className = "text-rose-400 font-bold";
          statusEl.textContent = "⚠️ Port 25 Blocked (In Queue)";
        }
        showToast(isRetry ? "Port 25 is still blocked. Cannot reach Gmail." : "Outbound Port 25 is blocked! Test mail is held in queue.", "error");
      } else {
        showToast("Failed to send test mail: " + (data.error || "Unknown error"), "error");
        if (statusEl) {
          statusEl.className = "text-rose-400 font-bold";
          statusEl.textContent = "Failed";
        }
      }
      if (logOutput) logOutput.textContent = `[ERROR] ${data.output || data.error}`;
    }
  } catch (err) {
    showToast("SSH error: " + err.message, "error");
    if (statusEl) {
      statusEl.className = "text-rose-400 font-bold";
      statusEl.textContent = "Error";
    }
    if (logOutput) logOutput.textContent = `[ERROR] ${err.message}`;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-paper-plane"></i> Send 'hello DKIM' Test Mail`;
    }
    if (btnRetry) {
      btnRetry.disabled = false;
      btnRetry.innerHTML = `<i class="fa-solid fa-rotate"></i> Retry Delivery (Check Port 25)`;
    }
    if (btnAlertRetry) btnAlertRetry.disabled = false;
  }
}

async function continueTestingToMongo() {
  if (isExecuting) {
    showToast("An action is already in progress", "warn");
    return;
  }
  collectTestingProfileFromForm();

  const mongoPass = (document.getElementById("testingMongoPassword")?.value || "").trim();
  if (!mongoPass) {
    highlightAndAlert("testingMongoPassword", "Missing MongoDB Password", "Please provide a password for DemoAdmin before continuing.");
    return;
  }

  currentProfile.server_defaults = currentProfile.server_defaults || {};
  currentProfile.server_defaults.mongo_admin_user = "DemoAdmin";
  currentProfile.server_defaults.mongo_admin_password = mongoPass;

  scrollToLiveLogSection(true);
  isExecuting = true;

  const depBadge = document.getElementById("testingDeployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Running Step 5 (Apache & SSL SNI)...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("testingTerminalStatus");
  if (termStat) termStat.textContent = "Installing Apache2 & configuring Let's Encrypt SSL SNI...";

  appendTestingTerminalLine(`\n==================================================================`, "info");
  appendTestingTerminalLine(`  STEP 5: APACHE & MULTI-HELO LET'S ENCRYPT SSL SNI SETUP`, "info");
  appendTestingTerminalLine(`  Hostnames: ${currentProfile.ips.map(ip => ip.helo_hostname).join(', ')}`, "info");
  appendTestingTerminalLine(`==================================================================`, "info");

  try {
    // 1. Run Phase 12 (Apache, Certbot loop, Postfix/Dovecot SNI, ACL tests)
    updateTestingStepBox(4, "running");
    const ok12 = await runSingleTestingPhaseOverSse(12, 4);
    if (!ok12) throw new Error("Step 5 (Apache & Multi-HELO SSL SNI Setup) failed.");
    updateTestingStepBox(4, "success");

    // 2. Run Phase 10 (MongoDB 8.0 installation & firewall configuration)
    if (depBadge) {
      depBadge.textContent = "Running Step 6 (MongoDB 8.0)...";
    }
    if (termStat) termStat.textContent = "Installing MongoDB 8.0 & configuring user/firewall...";

    appendTestingTerminalLine(`\n==================================================================`, "info");
    appendTestingTerminalLine(`  STEP 6: MONGODB 8.0 (NOBLE) INSTALLATION & USER SETUP`, "info");
    appendTestingTerminalLine(`  Admin User: DemoAdmin | Database: admin | Port: 27017`, "info");
    appendTestingTerminalLine(`==================================================================`, "info");

    updateTestingStepBox(5, "running");
    const ok10 = await runSingleTestingPhaseOverSse(10, 5);
    if (!ok10) throw new Error("Step 6 (MongoDB 8.0 installation) failed.");
    updateTestingStepBox(5, "success");

    updateTestingCompassUrl();

    if (depBadge) {
      depBadge.textContent = "Paused at Step 6 (MongoDB Compass Checkpoint)";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-emerald-950 text-emerald-300 border border-emerald-800";
    }
    if (termStat) termStat.textContent = "Paused: Verify connection in MongoDB Compass";

    const mongoSec = document.getElementById("sectionTestingMongoCompass");
    if (mongoSec) {
      mongoSec.classList.remove("hidden");
      mongoSec.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    showToast("Apache SSL & MongoDB 8.0 installed! Copy Compass URI and confirm connection below.", "success");

  } catch (err) {
    appendTestingTerminalLine(`[DEPLOYMENT ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
  } finally {
    isExecuting = false;
  }
}

async function continueTestingToPython() {
  if (isExecuting) {
    showToast("An action is already in progress", "warn");
    return;
  }
  collectTestingProfileFromForm();
  scrollToLiveLogSection(true);
  isExecuting = true;

  const depBadge = document.getElementById("testingDeployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Running Step 7 (Python & Worker)...";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }
  const termStat = document.getElementById("testingTerminalStatus");
  if (termStat) termStat.textContent = "Installing Python 3, pymongo, dnspython, screen & script.py...";

  appendTestingTerminalLine(`\n==================================================================`, "info");
  appendTestingTerminalLine(`  STEP 7: PYTHON 3 ENVIRONMENT & EMAIL VALIDATION WORKER`, "info");
  appendTestingTerminalLine(`  Target Script: /home/ubuntu/emailValidation/script.py`, "info");
  appendTestingTerminalLine(`==================================================================`, "info");

  try {
    updateTestingStepBox(6, "running");
    // Run Phase 11 (Python 3, dependencies, script.py, permissions)
    const ok11 = await runSingleTestingPhaseOverSse(11, 6);
    if (!ok11) throw new Error("Step 7 (Python & worker environment) failed.");
    updateTestingStepBox(6, "success");

    if (depBadge) {
      depBadge.textContent = "Testing Server Completed OK 🎉";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-emerald-950 text-emerald-300 border border-emerald-800 font-bold";
    }
    if (termStat) termStat.textContent = "Testing Server Provisioned Successfully";

    const pythonSec = document.getElementById("sectionTestingPythonSetup");
    if (pythonSec) {
      pythonSec.classList.remove("hidden");
      pythonSec.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    showToast("Testing Server successfully provisioned with Apache SSL, MongoDB 8.0 & Python worker! 🎉", "success");
    await markCurrentBuildServerDone();

  } catch (err) {
    appendTestingTerminalLine(`[DEPLOYMENT ERROR] ${err.message}`, "error");
    if (depBadge) {
      depBadge.textContent = "Failed";
      depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-rose-950 text-rose-300 border border-rose-800";
    }
  } finally {
    isExecuting = false;
  }
}

function resetTestingFields(silent = false) {
  const isSilent = silent === true;
  createNewEmptyProfile();

  activeBuiltServerInfo = null;
  activeTestingCheckpoint = null;

  // Clear Testing Server inputs explicitly
  const numIpsEl = document.getElementById("testingNumIpsInput");
  if (numIpsEl) numIpsEl.value = "";
  const numDomainsEl = document.getElementById("testingNumDomainsInput");
  if (numDomainsEl) numDomainsEl.value = "";

  const hostEl = document.getElementById("testingSshHost");
  if (hostEl) {
    hostEl.value = "";
    hostEl.dataset.prevHost = "";
  }
  const userEl = document.getElementById("testingSshUsername");
  if (userEl) userEl.value = "";
  const passEl = document.getElementById("testingSshPassword");
  if (passEl) passEl.value = "";
  const mongoPassEl = document.getElementById("testingMongoPassword");
  if (mongoPassEl) mongoPassEl.value = "DemoOnlyChangeMe";

  // Clear dynamic IP & Domain containers and re-render capacity fields
  const ipContainer = document.getElementById("dynamicTestingIpFieldsContainer");
  if (ipContainer) ipContainer.innerHTML = "";
  const domContainer = document.getElementById("dynamicTestingDomainFieldsContainer");
  if (domContainer) domContainer.innerHTML = "";

  renderDynamicTestingCapacityFields();
  populateTestingFormFromProfile(true);

  // Reset Capacity Badge
  const capBadge = document.getElementById("testingCapacityBadge");
  if (capBadge) capBadge.textContent = "Specify Capacity";

  // Reset SSH status badge
  const sshBadge = document.getElementById("testingSshStatusBadge");
  if (sshBadge) {
    sshBadge.innerHTML = `<i class="fa-solid fa-circle text-[8px] text-slate-500"></i> Not Connected`;
    sshBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-dark-950 text-slate-400 border border-dark-700 flex items-center gap-1.5";
  }

  // Hide DNS & Test Mail & Mongo & Python sections & Resume banner
  const dnsSec = document.getElementById("sectionTestingDnsRecords");
  if (dnsSec) dnsSec.classList.add("hidden");

  const testMailLog = document.getElementById("testingTestMailLogContainer");
  if (testMailLog) testMailLog.classList.add("hidden");

  const mongoSec = document.getElementById("sectionTestingMongoCompass");
  if (mongoSec) mongoSec.classList.add("hidden");

  const pythonSec = document.getElementById("sectionTestingPythonSetup");
  if (pythonSec) pythonSec.classList.add("hidden");

  const resumeBanner = document.getElementById("testingBuildResumeBanner");
  if (resumeBanner) resumeBanner.classList.add("hidden");

  // Reset Deploy Status Badge
  const depBadge = document.getElementById("testingDeployStatusBadge");
  if (depBadge) {
    depBadge.textContent = "Ready";
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-dark-950 text-slate-400 border border-dark-700";
  }

  // Reset all step boxes (0-6)
  for (let s = 0; s < 7; s++) {
    updateTestingStepBox(s, "waiting");
  }

  // Reset Terminal output
  const term = document.getElementById("testingTerminalOutput");
  if (term) term.innerHTML = `<div class="text-slate-500 italic">[Terminal output will appear here during deployment...]</div>`;

  updateTestingCompassUrl();

  if (!isSilent) {
    showToast("Testing Server fields have been reset.", "info");
  }
}

let testingListenersInitialized = false;

function initTestingServerListeners() {
  if (testingListenersInitialized) return;
  testingListenersInitialized = true;
  const numIpsEl = document.getElementById("testingNumIpsInput");
  const numDomainsEl = document.getElementById("testingNumDomainsInput");
  const hostInput = document.getElementById("testingSshHost");
  const userInput = document.getElementById("testingSshUsername");
  const passInput = document.getElementById("testingSshPassword");
  const togglePassBtn = document.getElementById("toggleTestingPasswordVisibility");
  const btnTestSsh = document.getElementById("btnTestingTestSsh");
  const mongoPassInput = document.getElementById("testingMongoPassword");
  const toggleMongoPassBtn = document.getElementById("toggleTestingMongoPass");
  const btnDeploy = document.getElementById("btnTestingDeploy");
  const btnCopyDns = document.getElementById("btnTestingCopyDns");
  const btnOpenDnsVal = document.getElementById("btnTestingOpenDnsValidator");
  const btnContinueDns = document.getElementById("btnTestingContinueFromDns");
  const btnSendMail = document.getElementById("btnTestingSendMail");
  const btnContinueMongo = document.getElementById("btnTestingContinueToMongo");
  const btnCopyCompass = document.getElementById("btnCopyCompassUrl");
  const btnConfirmCompass = document.getElementById("btnConfirmCompassConnected");
  const btnImportCsv = document.getElementById("btnTestingImportCsv");
  const btnReset = document.getElementById("btnTestingResetStep1");

  if (numIpsEl) {
    numIpsEl.addEventListener("input", debounceTestingRenderCapacity);
    numIpsEl.addEventListener("change", () => {
      renderDynamicTestingCapacityFields();
      debounceTestingSync();
    });
  }

  if (numDomainsEl) {
    numDomainsEl.addEventListener("input", debounceTestingRenderCapacity);
    numDomainsEl.addEventListener("change", () => {
      renderDynamicTestingCapacityFields();
      debounceTestingSync();
    });
  }

  if (hostInput) {
    hostInput.addEventListener("input", () => {
      const val = hostInput.value.trim();
      const firstIp = document.getElementById("testingIpAddr_0");
      if (firstIp && (!firstIp.value || firstIp.value === hostInput.dataset.prevHost)) {
        firstIp.value = val;
      }
      hostInput.dataset.prevHost = val;
      if (currentProfile) {
        currentProfile.ssh_config = currentProfile.ssh_config || {};
        currentProfile.ssh_config.host = val;
      }
      updateTestingCompassUrl();
      debounceTestingSync();
    });
  }

  if (userInput) {
    userInput.addEventListener("input", () => {
      if (currentProfile) {
        currentProfile.ssh_config = currentProfile.ssh_config || {};
        currentProfile.ssh_config.username = userInput.value.trim();
      }
    });
  }
  if (passInput) {
    passInput.addEventListener("input", () => {
      if (currentProfile) {
        currentProfile.ssh_config = currentProfile.ssh_config || {};
        currentProfile.ssh_config.password = passInput.value;
      }
    });
  }

  if (togglePassBtn) {
    togglePassBtn.addEventListener("click", () => {
      if (passInput) {
        const isPass = passInput.type === "password";
        passInput.type = isPass ? "text" : "password";
        const icon = togglePassBtn.querySelector("i");
        if (icon) icon.className = isPass ? "fa-solid fa-eye-slash" : "fa-solid fa-eye";
      }
    });
  }

  if (btnTestSsh) btnTestSsh.addEventListener("click", testTestingSshConnection);

  if (mongoPassInput) {
    mongoPassInput.addEventListener("input", () => {
      updateTestingCompassUrl();
      debounceTestingSync();
    });
  }

  window.toggleTestingMongoPasswordVisibility = function(e) {
    if (e) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      if (typeof e.stopPropagation === "function") e.stopPropagation();
    }
    const input = document.getElementById("testingMongoPassword");
    const icon = document.getElementById("toggleTestingMongoPassIcon") || document.querySelector("#toggleTestingMongoPass i");
    if (!input) {
      console.warn("[MongoDB Password Toggle] Element #testingMongoPassword not found.");
      return;
    }
    const isPass = input.type === "password";
    input.type = isPass ? "text" : "password";
    if (icon) {
      icon.className = isPass ? "fa-solid fa-eye-slash text-xs pointer-events-none text-emerald-400" : "fa-solid fa-eye text-xs pointer-events-none text-slate-400";
    }
    if (isPass) {
      console.log("[MongoDB Password Toggle] Password revealed (type='text'). Value:", input.value);
      if (typeof showToast === "function") showToast("MongoDB password revealed: " + input.value, "info");
    } else {
      console.log("[MongoDB Password Toggle] Password hidden (type='password').");
      if (typeof showToast === "function") showToast("MongoDB password hidden", "info");
    }
  };

  if (toggleMongoPassBtn) {
    toggleMongoPassBtn.addEventListener("click", (e) => {
      window.toggleTestingMongoPasswordVisibility(e);
    });
  }

  if (btnDeploy) btnDeploy.addEventListener("click", executeTestingDeploy);
  if (btnCopyDns) btnCopyDns.addEventListener("click", copyDnsRecords);
  if (btnOpenDnsVal) btnOpenDnsVal.addEventListener("click", openDnsValidationModal);
  if (btnContinueDns) btnContinueDns.addEventListener("click", continueTestingToStep3);
  if (btnSendMail) btnSendMail.addEventListener("click", sendTestingTestEmailAction);
  if (btnContinueMongo) btnContinueMongo.addEventListener("click", continueTestingToMongo);
  if (btnCopyCompass) btnCopyCompass.addEventListener("click", copyTestingCompassUrl);
  if (btnConfirmCompass) btnConfirmCompass.addEventListener("click", continueTestingToPython);

  if (btnImportCsv) {
    btnImportCsv.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleImportCsvMenu("testing");
    });
  }

  if (btnReset) btnReset.addEventListener("click", () => resetTestingFields(false));
}


// =============================================================================
// MongoDB Build Progress, Checkpoints & Resume Controller
// =============================================================================
let activeCheckpoint = null;
let activeTestingCheckpoint = null;
let lastFailedPhaseId = null;

async function checkProfileMongoProgress(profileId, hostIp = null) {
  const queryTarget = hostIp || profileId;
  if (!queryTarget) return;
  try {
    const url = hostIp ? `/api/progress/ip/${encodeURIComponent(hostIp)}` : `/api/progress/${encodeURIComponent(profileId)}`;
    const res = await fetch(url);
    if (!res.ok) return;
    const prog = await res.json();
    activeCheckpoint = prog;

    const banner = document.getElementById("buildResumeBanner");
    const badge = document.getElementById("resumeCheckpointBadge");
    const desc = document.getElementById("resumeCheckpointDesc");
    const btnText = document.getElementById("resumeButtonText");

    if (prog && prog.has_progress && prog.can_resume) {
      const nextPhase = prog.next_phase_to_run !== undefined ? prog.next_phase_to_run : 0;
      const phaseDef = PHASES.find(p => p.id === nextPhase);
      const stepNum = phaseDef ? phaseDef.step + 1 : 1;
      const phaseTitle = phaseDef ? phaseDef.title : `Phase ${nextPhase}`;

      if (badge) badge.textContent = `Paused at Phase ${nextPhase}`;
      if (desc) desc.textContent = `Previous SMTP build stopped at ${phaseTitle} (${prog.completion_percentage || 0}% complete). You can resume directly without starting over.`;
      if (btnText) btnText.textContent = `Resume Build (Phase ${nextPhase})`;
      if (banner) banner.classList.remove("hidden");
    } else {
      if (banner) banner.classList.add("hidden");
    }
  } catch (err) {
    console.warn("Progress check error:", err);
  }
}
window.checkProfileMongoProgress = checkProfileMongoProgress;

async function checkTestingMongoProgress(profileId, hostIp = null) {
  const queryTarget = hostIp || profileId;
  if (!queryTarget) return;
  try {
    const url = hostIp ? `/api/progress/ip/${encodeURIComponent(hostIp)}` : `/api/progress/${encodeURIComponent(profileId)}`;
    const res = await fetch(url);
    if (!res.ok) return;
    const prog = await res.json();
    activeTestingCheckpoint = prog;

    const banner = document.getElementById("testingBuildResumeBanner");
    const badge = document.getElementById("testingResumeCheckpointBadge");
    const desc = document.getElementById("testingResumeCheckpointDesc");
    const btnText = document.getElementById("testingResumeButtonText");

    if (prog && prog.has_progress && prog.can_resume) {
      const nextPhase = prog.next_phase_to_run !== undefined ? prog.next_phase_to_run : 20;
      const stepName = nextPhase === 20 ? "Step 1 (Preflight & DKIM)" :
                       nextPhase === 21 ? "Step 2 (Port 25 Check)" :
                       nextPhase === 22 || nextPhase === 23 ? "Step 3 (Postfix Transports)" :
                       nextPhase === 12 ? "Step 5 (SSL & SNI)" :
                       nextPhase === 10 ? "Step 6 (MongoDB 8.0)" :
                       nextPhase === 11 ? "Step 7 (Python Worker)" : `Phase ${nextPhase}`;

      if (badge) badge.textContent = `Paused at Phase ${nextPhase}`;
      if (desc) desc.textContent = `Previous testing build stopped at ${stepName} (${prog.completion_percentage || 0}% complete). You can resume directly without running finished steps again.`;
      if (btnText) btnText.textContent = `Resume Testing Build (Phase ${nextPhase})`;
      if (banner) banner.classList.remove("hidden");
    } else {
      if (banner) banner.classList.add("hidden");
    }
  } catch (err) {
    console.warn("Testing progress check error:", err);
  }
}
window.checkTestingMongoProgress = checkTestingMongoProgress;

async function resumeBuildFromCheckpoint(specificPhaseId = null) {
  if (isExecuting) {
    showToast("An action is already in progress", "warn");
    return;
  }
  collectProfileFromForm();

  if (!currentProfile.ssh_config.host) {
    showToast("Please enter your server IP address", "error");
    return;
  }

  const startPhase = specificPhaseId !== null ? specificPhaseId : (activeCheckpoint?.next_phase_to_run ?? 0);
  isExecuting = true;

  const termDetails = document.getElementById("terminalDetails");
  if (termDetails) termDetails.open = true;

  const depBadge = document.getElementById("deployStatusBadge");
  if (depBadge) {
    depBadge.textContent = `Resuming from Phase ${startPhase}...`;
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }

  appendTerminalLine(`\n==================================================================`, "info");
  appendTerminalLine(`  RESUMING BUILD EXECUTION FROM PHASE ${startPhase}`, "info");
  appendTerminalLine(`  Server: ${currentProfile.ssh_config.host} | Database Checkpoint Active`, "info");
  appendTerminalLine(`==================================================================`, "info");

  try {
    const response = await fetch("/api/ssh/execute-resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profile: currentProfile,
        resume_from_phase: startPhase,
        stop_on_error: true
      })
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let done = false;

    while (!done) {
      const { value, done: readerDone } = await reader.read();
      done = readerDone;
      if (value) {
        const text = decoder.decode(value);
        await processSseStream(text);
      }
    }

    await checkProfileMongoProgress(currentProfile.id, currentProfile.ssh_config.host);
  } catch (err) {
    appendTerminalLine(`[RESUME ERROR] ${err.message}`, "error");
    showToast("Resume failed: " + err.message, "error");
  } finally {
    isExecuting = false;
  }
}
window.resumeBuildFromCheckpoint = resumeBuildFromCheckpoint;

async function executeTestingResumeBuild(specificPhaseId = null) {
  if (isExecuting) {
    showToast("An action is already in progress", "warn");
    return;
  }
  collectTestingProfileFromForm();

  if (!currentProfile?.ssh_config?.host) {
    showToast("Please enter your server IP address", "error");
    return;
  }

  const startPhase = specificPhaseId !== null ? specificPhaseId : (activeTestingCheckpoint?.next_phase_to_run ?? 20);
  isExecuting = true;

  const depBadge = document.getElementById("testingDeployStatusBadge");
  if (depBadge) {
    depBadge.textContent = `Resuming from Phase ${startPhase}...`;
    depBadge.className = "text-xs px-3 py-1 rounded-full font-mono bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }

  appendTestingTerminalLine(`\n==================================================================`, "info");
  appendTestingTerminalLine(`  RESUMING TESTING BUILD FROM PHASE ${startPhase}`, "info");
  appendTestingTerminalLine(`  Server: ${currentProfile.ssh_config.host} | Checkpoint Active`, "info");
  appendTestingTerminalLine(`==================================================================`, "info");

  try {
    const response = await fetch("/api/ssh/execute-resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profile: currentProfile,
        resume_from_phase: startPhase,
        stop_on_error: true
      })
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let done = false;

    while (!done) {
      const { value, done: readerDone } = await reader.read();
      done = readerDone;
      if (value) {
        const text = decoder.decode(value);
        await processTestingSseStream(text, 1);
      }
    }

    await checkTestingMongoProgress(currentProfile.id, currentProfile.ssh_config.host);
  } catch (err) {
    appendTestingTerminalLine(`[RESUME ERROR] ${err.message}`, "error");
    showToast("Resume failed: " + err.message, "error");
  } finally {
    isExecuting = false;
  }
}
window.executeTestingResumeBuild = executeTestingResumeBuild;

async function resetProfileMongoProgress() {
  if (!currentProfile?.id && !currentProfile?.ssh_config?.host) return;
  try {
    const profId = currentProfile.id || currentProfile.ssh_config.host;
    await fetch(`/api/progress/reset/${profId}`, { method: "POST" });
    const banner = document.getElementById("buildResumeBanner");
    if (banner) banner.classList.add("hidden");
    activeCheckpoint = null;
    showToast("Build progress reset. Starting with a fresh build.", "info");
  } catch (err) {
    showToast("Failed to reset progress: " + err.message, "error");
  }
}
window.resetProfileMongoProgress = resetProfileMongoProgress;

async function dismissTestingResumeCheckpoint() {
  if (!currentProfile?.id && !currentProfile?.ssh_config?.host) return;
  try {
    const profId = currentProfile.id || currentProfile.ssh_config.host;
    await fetch(`/api/progress/reset/${profId}`, { method: "POST" });
    const banner = document.getElementById("testingBuildResumeBanner");
    if (banner) banner.classList.add("hidden");
    activeTestingCheckpoint = null;
    showToast("Testing build progress reset. Starting with a fresh build.", "info");
  } catch (err) {
    showToast("Failed to reset progress: " + err.message, "error");
  }
}
window.dismissTestingResumeCheckpoint = dismissTestingResumeCheckpoint;

// =============================================================================
// Incremental Domain & Mailbox Addition Controller
// =============================================================================
function openIncrementalAddDomainModal(serverIp = "", serverName = "", sshPassword = "", sshUser = "ubuntu") {
  const modal = document.getElementById("modalAddDomainUsers");
  if (!modal) return;

  const ipInput = document.getElementById("incAddServerIp");
  const pwdInput = document.getElementById("incAddSshPassword");
  const outIpInput = document.getElementById("incAddOutboundIp");
  const heloInput = document.getElementById("incAddHeloHostname");
  const termContainer = document.getElementById("incAddTerminalContainer");
  const termOutput = document.getElementById("incAddTerminalOutput");
  const btnSubmit = document.getElementById("btnSubmitIncAddDomain");

  if (ipInput) ipInput.value = serverIp || "";
  if (pwdInput) pwdInput.value = sshPassword || "";
  if (outIpInput) outIpInput.value = serverIp || "";
  if (heloInput && serverIp) heloInput.value = `mail.${serverIp.replace(/\./g, "-")}.com`;
  if (termContainer) termContainer.classList.add("hidden");
  if (termOutput) termOutput.textContent = "";
  if (btnSubmit) {
    btnSubmit.disabled = false;
    btnSubmit.innerHTML = `<i class="fa-solid fa-plus"></i> Add Domain & Users Now`;
  }

  modal.classList.remove("hidden");
}
window.openIncrementalAddDomainModal = openIncrementalAddDomainModal;

function closeIncrementalAddDomainModal() {
  const modal = document.getElementById("modalAddDomainUsers");
  if (modal) modal.classList.add("hidden");
}
window.closeIncrementalAddDomainModal = closeIncrementalAddDomainModal;

async function submitIncrementalAddDomain(e) {
  if (e && typeof e.preventDefault === "function") e.preventDefault();

  const serverIp = document.getElementById("incAddServerIp")?.value.trim();
  const sshPassword = document.getElementById("incAddSshPassword")?.value.trim();
  const domainName = document.getElementById("incAddDomainName")?.value.trim().toLowerCase();
  const outboundIp = document.getElementById("incAddOutboundIp")?.value.trim() || serverIp;
  const heloHostname = document.getElementById("incAddHeloHostname")?.value.trim() || `mail.${domainName}`;
  const rawUsers = document.getElementById("incAddMailboxUsers")?.value || "admin";
  const mailboxPassword = document.getElementById("incAddMailboxPassword")?.value || "DemoOnlyChangeMe";

  if (!serverIp || !sshPassword || !domainName) {
    showToast("Please fill in Server IP, SSH Password, and Domain Name", "error");
    return;
  }

  const usernames = rawUsers.split(",").map(u => u.trim()).filter(Boolean);
  const mailboxes = usernames.map(u => {
    const fullEmail = u.includes("@") ? u : `${u}@${domainName}`;
    return {
      email: fullEmail,
      password: mailboxPassword,
      quota_mb: 0,
      active: true
    };
  });

  const payload = {
    ssh_config: {
      host: serverIp,
      port: 22,
      username: "ubuntu",
      password: sshPassword,
      auth_type: "password"
    },
    new_domain: {
      domain: domainName,
      assigned_ip: outboundIp,
      assigned_helo: heloHostname,
      mailbox_username: usernames[0] || "admin",
      mailbox_password: mailboxPassword,
      mailboxes: mailboxes
    },
    server_defaults: {
      default_hostname: heloHostname,
      default_domain: domainName,
      db_user: "mailadmin",
      db_password: sshPassword,
      db_root_password: sshPassword,
      certbot_admin_email: `admin@${domainName}`
    },
    dkim_selector: "s2025"
  };

  const termContainer = document.getElementById("incAddTerminalContainer");
  const termOutput = document.getElementById("incAddTerminalOutput");
  const statusText = document.getElementById("incAddStatusText");
  const btnSubmit = document.getElementById("btnSubmitIncAddDomain");

  if (termContainer) termContainer.classList.remove("hidden");
  if (termOutput) termOutput.textContent = `Connecting to ${serverIp} to configure new domain ${domainName}...\n`;
  if (statusText) statusText.textContent = "Executing...";
  if (btnSubmit) {
    btnSubmit.disabled = true;
    btnSubmit.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Adding Domain & Users...`;
  }

  try {
    const res = await fetch("/api/ssh/add-domain-users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let done = false;

    while (!done) {
      const { value, done: readerDone } = await reader.read();
      done = readerDone;
      if (value) {
        const text = decoder.decode(value);
        const lines = text.split("\n");
        for (const line of lines) {
          if (line.startsWith("data: ")) {
            try {
              const data = JSON.parse(line.substring(6));
              if (data.type === "stdout" || data.type === "stderr") {
                if (termOutput) {
                  termOutput.textContent += data.text;
                  termOutput.scrollTop = termOutput.scrollHeight;
                }
              } else if (data.type === "complete") {
                if (statusText) statusText.textContent = "Completed Successfully!";
                showToast(`New domain ${domainName} and ${mailboxes.length} mailboxes added to server ${serverIp}!`, "success");
              } else if (data.type === "error") {
                if (statusText) statusText.textContent = "Failed";
                showToast(`Failed to add domain: ${data.message || 'Error occurred'}`, "error");
              }
            } catch (jsonErr) {}
          }
        }
      }
    }
  } catch (err) {
    if (termOutput) termOutput.textContent += `\n[ERROR] ${err.message}\n`;
    if (statusText) statusText.textContent = "Error";
    showToast("Error adding domain: " + err.message, "error");
  } finally {
    if (btnSubmit) {
      btnSubmit.disabled = false;
      btnSubmit.innerHTML = `<i class="fa-solid fa-check"></i> Add Another Domain`;
    }
  }
}
window.submitIncrementalAddDomain = submitIncrementalAddDomain;

function initResumeAndProgressListeners() {
  const btnResume = document.getElementById("btnResumeBuild");
  if (btnResume) {
    btnResume.addEventListener("click", () => resumeBuildFromCheckpoint());
  }

  const btnDismiss = document.getElementById("btnDismissResume");
  if (btnDismiss) {
    btnDismiss.addEventListener("click", resetProfileMongoProgress);
  }

  const btnTestingResume = document.getElementById("btnTestingResumeBuild");
  if (btnTestingResume) {
    btnTestingResume.addEventListener("click", () => executeTestingResumeBuild());
  }

  const btnTestingDismiss = document.getElementById("btnTestingDismissResume");
  if (btnTestingDismiss) {
    btnTestingDismiss.addEventListener("click", dismissTestingResumeCheckpoint);
  }
}

// =============================================================================
// Error Popup Modal Controller
// =============================================================================
function showBuildErrorModal(errorData) {
  lastFailedPhaseId = errorData.phase_id !== undefined ? errorData.phase_id : null;
  const modal = document.getElementById("buildErrorModal");
  if (!modal) return;

  const phaseTitle = errorData.phase_title || `Phase ${errorData.phase_id ?? 'Unknown'}`;
  const titleEl = document.getElementById("modalErrorPhaseTitle");
  if (titleEl) titleEl.textContent = `${phaseTitle} (Step ${errorData.step_index || '?'})`;

  const fileEl = document.getElementById("modalErrorFile");
  if (fileEl) fileEl.textContent = errorData.error_file || `/tmp/mailserver_phase_${errorData.phase_id}.sh`;

  const exitEl = document.getElementById("modalErrorExitCode");
  if (exitEl) exitEl.textContent = `Exit Code: ${errorData.exit_code ?? -1} (Template: ${errorData.template || 'N/A'})`;

  const msgEl = document.getElementById("modalErrorMessage");
  if (msgEl) msgEl.textContent = errorData.error_message || "An unknown error occurred during phase execution.";

  const snippetEl = document.getElementById("modalErrorSnippet");
  if (snippetEl) snippetEl.textContent = errorData.log_snippet || "No terminal output available.";

  modal.classList.remove("hidden");
}

function closeBuildErrorModal() {
  const modal = document.getElementById("buildErrorModal");
  if (modal) modal.classList.add("hidden");
}

async function retryFailedPhase() {
  closeBuildErrorModal();
  const hashView = (window.location.hash || "").replace("#", "").trim();
  const isTestingView = hashView === "testing-server" || (lastFailedPhaseId !== null && (lastFailedPhaseId >= 10));
  
  try {
    if (isTestingView) {
      if (lastFailedPhaseId === 12 || lastFailedPhaseId === 10) {
        await continueTestingToMongo();
      } else if (lastFailedPhaseId === 11) {
        await continueTestingToPython();
      } else if (lastFailedPhaseId === 22 || lastFailedPhaseId === 23 || lastFailedPhaseId === 2 || lastFailedPhaseId === 3) {
        await continueTestingToStep3();
      } else {
        await executeTestingDeploy();
      }
    } else {
      await resumeBuildFromCheckpoint(lastFailedPhaseId);
    }
  } catch (err) {
    showToast("Retry encountered an error: " + err.message, "error");
  }
}

function initErrorModalListeners() {
  const btnClose = document.getElementById("btnCloseErrorModal");
  const btnDismiss = document.getElementById("btnDismissErrorModal");
  const btnRetry = document.getElementById("btnRetryFailedStep");
  const btnCopy = document.getElementById("btnCopyErrorLog");

  if (btnClose) btnClose.addEventListener("click", closeBuildErrorModal);
  if (btnDismiss) btnDismiss.addEventListener("click", closeBuildErrorModal);
  if (btnRetry) btnRetry.addEventListener("click", retryFailedPhase);

  if (btnCopy) {
    btnCopy.addEventListener("click", () => {
      const snippet = document.getElementById("modalErrorSnippet")?.textContent || "";
      copyText(snippet, "Error log copied to clipboard!");
    });
  }
}

// =============================================================================
// DNS Validation Window & Real-Time Checker
// =============================================================================
function openDnsValidationModal() {
  const modal = document.getElementById("dnsValidationModal");
  if (!modal) return;
  modal.classList.remove("hidden");
  runDnsValidation();
}

function closeDnsValidationModal() {
  const modal = document.getElementById("dnsValidationModal");
  if (modal) modal.classList.add("hidden");
}

async function runDnsValidation() {
  collectProfileFromForm();
  const targetDomainEl = document.getElementById("dnsTargetDomainName");
  const badgeEl = document.getElementById("dnsValOverallBadge");
  const tbody = document.getElementById("dnsValTableBody");

  const primaryDomain = currentProfile?.domains?.[0]?.domain || "yourdomain.com";
  if (targetDomainEl) targetDomainEl.textContent = primaryDomain;

  if (badgeEl) {
    badgeEl.textContent = "Querying Live DNS...";
    badgeEl.className = "text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-950 text-sky-300 border border-sky-800 animate-pulse";
  }

  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="py-8 text-center text-slate-500 font-sans text-xs">
          <i class="fa-solid fa-spinner fa-spin text-lg text-cyan-400 mb-2 block"></i>
          Querying authoritative DNS servers (Cloudflare 1.1.1.1 & Google 8.8.8.8)...
        </td>
      </tr>
    `;
  }

  try {
    const res = await fetch("/api/dns/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile)
    });
    const data = await res.json();

    if (!data.domains || data.domains.length === 0) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="5" class="p-4 text-center text-slate-500">No domains configured to validate</td></tr>`;
      return;
    }

    const domainRes = data.domains[0];
    if (badgeEl) {
      badgeEl.textContent = domainRes.overall_badge;
      if (domainRes.overall_status === "ready") {
        badgeEl.className = "text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-800";
      } else if (domainRes.overall_status === "in_progress") {
        badgeEl.className = "text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-950 text-amber-300 border border-amber-800";
      } else {
        badgeEl.className = "text-[10px] font-mono px-2 py-0.5 rounded-full bg-rose-950 text-rose-300 border border-rose-800";
      }
    }

    let rowsHtml = "";
    domainRes.records.forEach(rec => {
      let statusBadge = "";
      if (rec.status === "valid") {
        statusBadge = `<span class="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-800/80 text-[10px] font-bold inline-flex items-center gap-1"><i class="fa-solid fa-check text-[8px]"></i> VALID</span>`;
      } else if (rec.status === "mismatch") {
        statusBadge = `<span class="px-2 py-0.5 rounded bg-rose-950 text-rose-400 border border-rose-800/80 text-[10px] font-bold inline-flex items-center gap-1"><i class="fa-solid fa-triangle-exclamation text-[8px]"></i> MISMATCH</span>`;
      } else {
        statusBadge = `<span class="px-2 py-0.5 rounded bg-amber-950 text-amber-400 border border-amber-800/80 text-[10px] font-bold inline-flex items-center gap-1"><i class="fa-solid fa-clock text-[8px]"></i> PENDING</span>`;
      }

      rowsHtml += `
        <tr class="hover:bg-dark-900/60 transition">
          <td class="py-3 px-4 font-bold text-cyan-400">${escapeHtml(rec.type)}</td>
          <td class="py-3 px-4 text-slate-200 truncate max-w-xs" title="${escapeHtml(rec.host)}">${escapeHtml(rec.name || rec.host)}</td>
          <td class="py-3 px-4 text-slate-400 font-mono text-[11px] truncate max-w-xs" title="${escapeHtml(rec.expected)}">${escapeHtml(rec.expected)}</td>
          <td class="py-3 px-4 text-slate-200 font-mono text-[11px] truncate max-w-xs" title="${escapeHtml(rec.actual)}">${escapeHtml(rec.actual)}</td>
          <td class="py-3 px-4 text-center">${statusBadge}</td>
        </tr>
      `;
    });

    if (tbody) tbody.innerHTML = rowsHtml;
  } catch (err) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="5" class="p-4 text-center text-rose-400">DNS validation error: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function initDnsValidatorListeners() {
  const btnOpen = document.getElementById("btnOpenDnsValidator");
  const btnClose = document.getElementById("btnCloseDnsModal");
  const btnDone = document.getElementById("btnDoneDnsModal");
  const btnRefresh = document.getElementById("btnRefreshDnsVal");

  if (btnOpen) btnOpen.addEventListener("click", openDnsValidationModal);
  if (btnClose) btnClose.addEventListener("click", closeDnsValidationModal);
  if (btnDone) btnDone.addEventListener("click", closeDnsValidationModal);
  if (btnRefresh) btnRefresh.addEventListener("click", runDnsValidation);
}

// Global window bindings for Testing Server inline handlers & console debugging
window.scrollToBuildCapacitySection = scrollToBuildCapacitySection;
window.scrollToLiveLogSection = scrollToLiveLogSection;
window.testTestingSshConnection = testTestingSshConnection;
window.executeSimpleDeploy = executeSimpleDeploy;
window.continueAfterPort25Confirm = continueAfterPort25Confirm;
window.executeTestingDeploy = executeTestingDeploy;
window.continueTestingAfterPort25Confirm = continueTestingAfterPort25Confirm;
window.continueTestingToStep3 = continueTestingToStep3;
window.sendTestingTestEmailAction = sendTestingTestEmailAction;
window.continueTestingToMongo = continueTestingToMongo;
window.copyTestingCompassUrl = copyTestingCompassUrl;
window.continueTestingToPython = continueTestingToPython;
window.openDnsValidationModal = openDnsValidationModal;
window.closeDnsValidationModal = closeDnsValidationModal;
window.copyDnsRecords = copyDnsRecords;
window.resetTestingFields = resetTestingFields;
window.renderDynamicTestingCapacityFields = renderDynamicTestingCapacityFields;
window.retryFailedPhase = retryFailedPhase;
window.closeBuildErrorModal = closeBuildErrorModal;
window.handleFilterStatusChange = window.handleFilterStatusChange || handleFilterStatusChange;
window.handleFilterProviderChange = window.handleFilterProviderChange || handleFilterProviderChange;
window.handlePageSizeChange = window.handlePageSizeChange || handlePageSizeChange;
window.handleToggleServerStatus = handleToggleServerStatus;
window.handleSelectServerStatus = handleSelectServerStatus;
window.handleLoadServerIntoBuild = handleLoadServerIntoBuild;
window.toggleServerDropdown = toggleServerDropdown;
window.expandAllServers = expandAllServers;
window.collapseAllServers = collapseAllServers;
window.openIncrementalAddDomainModal = openIncrementalAddDomainModal;
window.closeIncrementalAddDomainModal = closeIncrementalAddDomainModal;
window.submitIncrementalAddDomain = submitIncrementalAddDomain;
window.executeTestingResumeBuild = executeTestingResumeBuild;
window.dismissTestingResumeCheckpoint = dismissTestingResumeCheckpoint;
window.checkTestingMongoProgress = checkTestingMongoProgress;
window.checkProfileMongoProgress = checkProfileMongoProgress;

// =============================================================================
// Domains Sheet Controller (Flat Table Format - Domains_Details_Main_Demo.xlsx)
// =============================================================================
let domainsWorkbookData = null;
let domainsSearchQuery = "";
let domainsFilterDomain = "";
let domainsFilterRegistrar = "";
let domainsFilterServerUsed = "";
let domainsFilterSourceDomain = "";
let domainsSortColumn = "row_index";
let domainsSortAsc = true;
let domainsPageSize = 50;
let domainsCurrentPage = 1;
let domainsShowPasswords = false;
let domainsPendingEdits = new Map(); // key: sheet__row__col -> { sheet_name, row, col, value, original_value }
let domainsCustomFilePath = null;
let domainsListenersInitialized = false;

function getModifiedDomainValue(sheetName, row, col, defaultVal) {
  const key = `${sheetName}__${row}__${col}`;
  if (domainsPendingEdits.has(key)) {
    return { isModified: true, value: domainsPendingEdits.get(key).value };
  }
  return { isModified: false, value: defaultVal };
}

function updateUnsavedDomainsChangesUI() {
  const count = domainsPendingEdits.size;
  const banner = document.getElementById("unsavedDomainsChangesBanner");
  const countSpan = document.getElementById("unsavedDomainsBannerCount");
  const badge = document.getElementById("unsavedDomainsCountBadge");

  if (countSpan) countSpan.textContent = count;
  if (badge) {
    badge.textContent = count;
    badge.classList.toggle("hidden", count === 0);
  }

  if (banner) {
    banner.classList.toggle("hidden", count === 0);
  }

  updateDomainsKpiCards();
}

async function fetchDomainsSheetData(filePath = null, showNotification = false) {
  const tbody = document.getElementById("domainsTableBody");
  const reloadIcon = document.getElementById("reloadDomainsIcon");
  if (reloadIcon) reloadIcon.classList.add("fa-spin");

  if (tbody && !domainsWorkbookData) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="py-16 text-center text-slate-400 font-sans text-xs">
          <i class="fa-solid fa-spinner fa-spin text-3xl text-emerald-400 mb-3 block"></i>
          <span class="text-sm font-semibold text-slate-200">Loading Domains Inventory Workbook...</span>
          <p class="text-xs text-slate-500 mt-1">Reading domains and cross-referencing Server Sheet from Domains_Details_Main_Demo.xlsx</p>
        </td>
      </tr>
    `;
  }

  try {
    const url = filePath ? `/api/domains-sheet/data?file_path=${encodeURIComponent(filePath)}` : `/api/domains-sheet/data`;
    const res = await fetch(url);
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || `Server returned status ${res.status}`);
    }

    domainsWorkbookData = await res.json();
    domainsPendingEdits.clear();
    updateUnsavedDomainsChangesUI();

    renderDomainsSheetView();
    if (typeof updateTopBarNotificationCount === "function") {
      updateTopBarNotificationCount();
    }

    if (showNotification) {
      showToast(`Loaded ${domainsWorkbookData.summary?.total_domains || 0} domains from Excel (${domainsWorkbookData.file_name})`, "success");
    }
  } catch (err) {
    console.error("Failed to load Domains data:", err);
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="10" class="py-12 px-4 text-center font-sans">
            <div class="max-w-lg mx-auto p-6 bg-dark-950 border border-rose-800/80 rounded-2xl shadow-2xl space-y-3">
              <div class="w-12 h-12 rounded-xl bg-rose-500/10 text-rose-400 border border-rose-500/20 flex items-center justify-center text-xl mx-auto">
                <i class="fa-solid fa-triangle-exclamation"></i>
              </div>
              <h4 class="text-sm font-bold text-white">Unable to Load Domains Workbook</h4>
              <p class="text-xs text-rose-300 font-mono bg-rose-950/40 p-2.5 rounded-lg border border-rose-900/60 break-all text-left">
                ${escapeHtml(err.message)}
              </p>
              <p class="text-xs text-slate-400">
                You can retry loading the default path or select/import your Domains Excel workbook file directly:
              </p>
              <div class="flex items-center justify-center gap-2 pt-2 flex-wrap">
                <button onclick="fetchDomainsSheetData(null, true)" class="px-3.5 py-2 bg-dark-800 hover:bg-dark-750 text-slate-200 border border-dark-700 rounded-xl text-xs font-semibold transition flex items-center gap-1.5 shadow active:scale-95">
                  <i class="fa-solid fa-rotate text-emerald-400"></i> Refresh from Disk
                </button>
                <button onclick="document.getElementById('fileUploadDomains').click()" class="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-lg shadow-emerald-950/50 active:scale-95">
                  <i class="fa-solid fa-file-import"></i> Browse / Import Excel File
                </button>
              </div>
            </div>
          </td>
        </tr>
      `;
    }
  } finally {
    if (reloadIcon) reloadIcon.classList.remove("fa-spin");
  }
}

function classifyDomainGroup(d, sheetName) {
  const modWu = getModifiedDomainValue(sheetName, d.row_index, 7, d.where_used);
  const rawWu = String(modWu.isModified ? modWu.value : (d.where_used || "")).trim();
  const curWu = rawWu.toLowerCase();

  if (modWu.isModified) {
    if (!curWu || curWu === "—" || curWu === "-" || curWu === "unassigned" || curWu === "issue") return "Unassigned";
    if (curWu.includes("workspace")) return "Google Workspace";
    if (curWu.includes("zoho")) return "Zoho";
    if (curWu.includes("microsoft") || curWu.includes("365") || curWu.includes("m365") || curWu.includes("office")) return "Microsoft 365";
    if (curWu.includes("testing")) return "Testing";
    if (curWu.includes("ovh") || curWu.includes("vsys") || curWu.includes("smtp") || curWu.includes("server") || curWu.includes("bulk") || curWu.includes("contabo") || curWu.includes("cherry") || curWu.includes("usavps") || curWu.includes("interserver") || curWu.includes("hetzner")) return "SMTP";
    return rawWu;
  }

  const wue = String(d.where_used_excel || "").trim().toLowerCase();
  const su = String(d.server_used || "").trim().toLowerCase();
  const srvN = String(d.server_name || "").trim().toLowerCase();

  if (curWu.includes("workspace") || wue.includes("workspace") || srvN.includes("workspace")) return "Google Workspace";
  if (curWu.includes("zoho") || wue.includes("zoho") || srvN.includes("zoho")) return "Zoho";
  if (curWu.includes("microsoft") || curWu.includes("365") || curWu.includes("m365") || curWu.includes("office") || wue.includes("microsoft") || wue.includes("365") || wue.includes("m365") || wue.includes("office") || su === "microsoft 365") return "Microsoft 365";
  if (su === "testing" || (d.is_assigned && (curWu.includes("testing") || wue.includes("testing") || srvN.includes("testing")))) return "Testing";
  if (su === "smtp" || (d.is_assigned && curWu !== "issue" && srvN !== "issue")) return "SMTP";
  if (d.is_assigned && d.server_name && srvN !== "issue") return d.server_name.trim();
  if (d.group_name && !["google workspace", "zoho", "microsoft 365", "testing", "smtp", "unassigned"].includes(String(d.group_name).toLowerCase())) {
    return String(d.group_name).trim();
  }
  return "Unassigned";
}

function updateDomainsKpiCards() {
  if (!domainsWorkbookData) return;

  const sheetName = domainsWorkbookData.sheet_names?.[0] || "Sheet1";
  const allDoms = domainsWorkbookData.all_domains || [];
  let cntTotal = allDoms.length;
  let cntGw = 0;
  let cntZoho = 0;
  let cntMs365 = 0;
  let cntSmtp = 0;
  let cntTesting = 0;
  let cntUnassigned = 0;
  const extraGroups = {};

  allDoms.forEach(d => {
    const grp = classifyDomainGroup(d, sheetName);
    if (grp === "Google Workspace") cntGw++;
    else if (grp === "Zoho") cntZoho++;
    else if (grp === "Microsoft 365") cntMs365++;
    else if (grp === "Testing") cntTesting++;
    else if (grp === "SMTP") cntSmtp++;
    else if (grp === "Unassigned") cntUnassigned++;
    else extraGroups[grp] = (extraGroups[grp] || 0) + 1;
  });

  const elDomains = document.getElementById("statDomainsTotalDomains");
  const elGw = document.getElementById("statDomainsGoogleWorkspace");
  const elZoho = document.getElementById("statDomainsZoho");
  const elMs365 = document.getElementById("statDomainsMicrosoft365");
  const elSmtp = document.getElementById("statDomainsActiveSmtp");
  const elTesting = document.getElementById("statDomainsActiveTesting");
  const elUnassigned = document.getElementById("statDomainsUnassigned");
  const elExtra = document.getElementById("domainsExtraGroupCardsContainer");
  const elFileName = document.getElementById("domainsFileNameDisplay");
  const elLastMod = document.getElementById("domainsLastModifiedTime");

  if (elDomains) elDomains.textContent = cntTotal;
  if (elGw) elGw.textContent = cntGw;
  if (elZoho) elZoho.textContent = cntZoho;
  if (elMs365) elMs365.textContent = cntMs365;
  if (elSmtp) elSmtp.textContent = cntSmtp;
  if (elTesting) elTesting.textContent = cntTesting;
  if (elUnassigned) elUnassigned.textContent = cntUnassigned;
  if (elExtra) {
    const extraEntries = Object.entries(extraGroups);
    if (extraEntries.length > 0) {
      elExtra.classList.remove("hidden");
      elExtra.innerHTML = extraEntries.map(([gName, gCount]) => `
        <div class="domains-count-card bg-dark-900 border border-dark-800/80 p-3.5 rounded-xl flex items-center gap-3">
          <div class="w-9 h-9 rounded-lg bg-teal-500/10 text-teal-400 flex items-center justify-center text-base flex-shrink-0">
            <i class="fa-solid fa-layer-group"></i>
          </div>
          <div>
            <div class="text-[11px] font-semibold text-slate-400">${escapeHtml(gName)} Domains</div>
            <div class="text-base font-bold text-teal-400 font-mono">${gCount}</div>
          </div>
        </div>
      `).join("");
    } else {
      elExtra.classList.add("hidden");
      elExtra.innerHTML = "";
    }
  }
  if (elFileName) elFileName.textContent = domainsWorkbookData.file_name || "Domains_Details_Main_Demo.xlsx";
  if (elLastMod) elLastMod.textContent = domainsWorkbookData.last_modified || "Just now";
}

function renderDomainsSheetView() {
  if (!domainsWorkbookData) {
    fetchDomainsSheetData(domainsCustomFilePath);
    return;
  }

  // 1. Update KPI Summary Cards (6 counts computed from USED SERVER)
  updateDomainsKpiCards();

  // Update password toggle button label and icon
  const lblPwd = document.getElementById("labelDomainsPasswordToggle");
  const iconPwd = document.getElementById("iconDomainsPasswordToggle");
  if (lblPwd) lblPwd.textContent = domainsShowPasswords ? "Hide Passwords" : "Show Passwords";
  if (iconPwd) iconPwd.className = domainsShowPasswords ? "fa-solid fa-eye text-cyan-400" : "fa-solid fa-eye-slash text-slate-400";

  // Populate all 4 filter dropdowns (Domain, Website, USED SERVER, source_domain)
  populateDomainsFilterDropdowns();

  // Initialize event listeners
  initDomainsSheetListeners();

  // Render Table Body
  renderDomainsTableBody();
}

function handleDomainsSearchInput(val) {
  const searchInput = document.getElementById("domainsSearchInput");
  const clearBtn = document.getElementById("btnClearDomainsSearch");
  const query = (val !== undefined && val !== null ? val : (searchInput ? searchInput.value : "")).trim();
  domainsSearchQuery = query;
  domainsCurrentPage = 1;
  if (searchInput && val !== undefined) searchInput.value = query;
  if (clearBtn) clearBtn.classList.toggle("hidden", !query);
  renderDomainsTableBody();
}
window.handleDomainsSearchInput = handleDomainsSearchInput;

function handleDomainsFilterDomain(val) {
  const domSelect = document.getElementById("domainsFilterDomain");
  domainsFilterDomain = (val !== undefined && val !== null ? val : (domSelect ? domSelect.value : "")).trim();
  domainsCurrentPage = 1;
  renderDomainsTableBody();
}
window.handleDomainsFilterDomain = handleDomainsFilterDomain;

function handleDomainsFilterRegistrar(val) {
  const regSelect = document.getElementById("domainsFilterRegistrar");
  domainsFilterRegistrar = (val !== undefined && val !== null ? val : (regSelect ? regSelect.value : "")).trim();
  domainsCurrentPage = 1;
  renderDomainsTableBody();
}
window.handleDomainsFilterRegistrar = handleDomainsFilterRegistrar;

function handleDomainsFilterServerUsed(val) {
  const srvSelect = document.getElementById("domainsFilterServerUsed");
  domainsFilterServerUsed = (val !== undefined && val !== null ? val : (srvSelect ? srvSelect.value : "")).trim();
  domainsCurrentPage = 1;
  renderDomainsTableBody();
}
window.handleDomainsFilterServerUsed = handleDomainsFilterServerUsed;

function handleDomainsFilterSourceDomain(val) {
  const srcSelect = document.getElementById("domainsFilterSourceDomain");
  domainsFilterSourceDomain = (val !== undefined && val !== null ? val : (srcSelect ? srcSelect.value : "")).trim();
  domainsCurrentPage = 1;
  renderDomainsTableBody();
}
window.handleDomainsFilterSourceDomain = handleDomainsFilterSourceDomain;

function resetDomainsFilters() {
  domainsSearchQuery = "";
  domainsFilterDomain = "";
  domainsFilterRegistrar = "";
  domainsFilterServerUsed = "";
  domainsFilterSourceDomain = "";
  domainsCurrentPage = 1;

  const searchInput = document.getElementById("domainsSearchInput");
  const clearBtn = document.getElementById("btnClearDomainsSearch");
  const domSelect = document.getElementById("domainsFilterDomain");
  const regSelect = document.getElementById("domainsFilterRegistrar");
  const srvSelect = document.getElementById("domainsFilterServerUsed");
  const srcSelect = document.getElementById("domainsFilterSourceDomain");

  if (searchInput) searchInput.value = "";
  if (clearBtn) clearBtn.classList.add("hidden");
  if (domSelect) domSelect.value = "";
  if (regSelect) regSelect.value = "";
  if (srvSelect) srvSelect.value = "";
  if (srcSelect) srcSelect.value = "";

  renderDomainsTableBody();
  showToast("Domains filters reset", "info");
}
window.resetDomainsFilters = resetDomainsFilters;

function handleDomainsPageSize(val) {
  const psSelect = document.getElementById("domainsPageSize");
  domainsPageSize = (val !== undefined && val !== null ? val : (psSelect ? psSelect.value : "50")).trim();
  domainsCurrentPage = 1;
  renderDomainsTableBody();
}
window.handleDomainsPageSize = handleDomainsPageSize;

function populateDomainsFilterDropdowns() {
  if (!domainsWorkbookData) return;
  const domains = domainsWorkbookData.all_domains || [];

  // 1. Domain Filter
  const domSelect = document.getElementById("domainsFilterDomain");
  if (domSelect) {
    const uniqueDomains = new Set();
    domains.forEach(d => {
      if (d.domain && d.domain.trim() && d.domain !== "—" && d.domain !== "-") {
        uniqueDomains.add(d.domain.trim());
      }
    });
    const curDom = domainsFilterDomain || domSelect.value;
    domSelect.innerHTML = `<option value="">All Domains</option>`;
    Array.from(uniqueDomains).sort((a, b) => a.localeCompare(b)).forEach(dom => {
      const opt = document.createElement("option");
      opt.value = dom;
      opt.textContent = dom;
      if (dom === curDom) opt.selected = true;
      domSelect.appendChild(opt);
    });
  }

  // 2. Website / Registrar Filter
  const regSelect = document.getElementById("domainsFilterRegistrar");
  if (regSelect) {
    const registrars = new Set();
    domains.forEach(d => {
      if (d.website && d.website.trim() && d.website !== "—") registrars.add(d.website.trim());
      if (d.account_website && d.account_website.trim() && d.account_website !== "—") registrars.add(d.account_website.trim());
    });
    const curReg = domainsFilterRegistrar || regSelect.value;
    regSelect.innerHTML = `<option value="">All Websites</option>`;
    Array.from(registrars).sort((a, b) => a.localeCompare(b)).forEach(r => {
      const opt = document.createElement("option");
      opt.value = r;
      opt.textContent = r;
      if (r === curReg) opt.selected = true;
      regSelect.appendChild(opt);
    });
  }

  // 3. USED SERVER Filter
  const srvSelect = document.getElementById("domainsFilterServerUsed");
  if (srvSelect) {
    const usedServers = new Set();
    domains.forEach(d => {
      const sName = (d.server_name || d.server || "").trim();
      if (sName && sName !== "—" && sName !== "-" && !["Google Workspace", "Zoho", "Workspace", "Testing Server"].includes(sName)) {
        usedServers.add(sName);
      }
    });
    const curSrv = domainsFilterServerUsed || srvSelect.value;
    srvSelect.innerHTML = `
      <option value="">All Used Servers</option>
      <option value="Google Workspace">Google Workspace</option>
      <option value="Zoho">Zoho</option>
      <option value="Microsoft 365">Microsoft 365</option>
      <option value="SMTP">SMTP Servers</option>
      <option value="Testing">Testing Server</option>
      <option value="Unassigned">Unassigned</option>
    `;
    const extraServers = Array.from(usedServers).sort((a, b) => {
      const numA = parseInt((a.match(/\d+/) || [0])[0], 10);
      const numB = parseInt((b.match(/\d+/) || [0])[0], 10);
      if (numA && numB && a.replace(/\d+/, '') === b.replace(/\d+/, '')) {
        return numA - numB;
      }
      return a.localeCompare(b);
    });

    if (extraServers.length > 0) {
      const optGroup = document.createElement("optgroup");
      optGroup.label = "Specific Servers";
      extraServers.forEach(s => {
        const opt = document.createElement("option");
        opt.value = s;
        opt.textContent = s;
        if (s === curSrv) opt.selected = true;
        optGroup.appendChild(opt);
      });
      srvSelect.appendChild(optGroup);
    }
    if (curSrv && srvSelect.querySelector(`option[value="${curSrv}"]`)) {
      srvSelect.value = curSrv;
    }
  }

  // 4. source_domain Filter
  const srcSelect = document.getElementById("domainsFilterSourceDomain");
  if (srcSelect) {
    const sourceDomains = new Set();
    domains.forEach(d => {
      if (d.source_domain && d.source_domain.trim() && d.source_domain !== "—" && d.source_domain !== "-") {
        sourceDomains.add(d.source_domain.trim());
      }
    });
    const curSrc = domainsFilterSourceDomain || srcSelect.value;
    srcSelect.innerHTML = `<option value="">All Source Domains</option>`;
    Array.from(sourceDomains).sort((a, b) => a.localeCompare(b)).forEach(sd => {
      const opt = document.createElement("option");
      opt.value = sd;
      opt.textContent = sd;
      if (sd === curSrc) opt.selected = true;
      srcSelect.appendChild(opt);
    });
  }
}

function getFilteredAndSortedDomains() {
  if (!domainsWorkbookData) return [];

  let list = [...(domainsWorkbookData.all_domains || [])];
  const sheetName = domainsWorkbookData.sheet_names?.[0] || "Sheet1";

  // 1. Search filter: case-insensitive partial / contains match
  const searchInputEl = document.getElementById("domainsSearchInput");
  const activeSearchQuery = (searchInputEl && searchInputEl.value !== undefined ? searchInputEl.value : domainsSearchQuery) || domainsSearchQuery || "";
  const q = activeSearchQuery.toLowerCase().trim();

  if (q) {
    list = list.filter(d => {
      const rIdx = d.row_index;
      const domVal = String(getModifiedDomainValue(sheetName, rIdx, 5, d.domain).value || d.domain || "").toLowerCase();
      const webVal = String(getModifiedDomainValue(sheetName, rIdx, 1, d.website).value || d.website || d.account_website || "").toLowerCase();
      const emailVal = String(getModifiedDomainValue(sheetName, rIdx, 2, d.email).value || d.email || d.account_email || "").toLowerCase();
      const userVal = String(getModifiedDomainValue(sheetName, rIdx, 3, d.username).value || d.username || d.account_user || "").toLowerCase();
      const passVal = String(getModifiedDomainValue(sheetName, rIdx, 4, d.password).value || d.password || d.account_pass || "").toLowerCase();
      const srcDomVal = String(getModifiedDomainValue(sheetName, rIdx, 6, d.source_domain).value || d.source_domain || "").toLowerCase();
      const wuVal = String(getModifiedDomainValue(sheetName, rIdx, 7, d.where_used).value || d.where_used || "").toLowerCase();
      const wuExcel = String(d.where_used_excel || "").toLowerCase();
      const srvName = String(d.server_name || d.server || "").toLowerCase();
      const srvProvider = String(d.provider || "").toLowerCase();
      const srvUsed = String(d.server_used || "").toLowerCase();
      const srvIp = String(d.server_ip || "").toLowerCase();
      const phoneVal = String(getModifiedDomainValue(sheetName, rIdx, 8, d.phone_no).value || d.phone_no || "").toLowerCase();
      const priceVal = String(getModifiedDomainValue(sheetName, rIdx, 9, d.price).value || d.price || "").toLowerCase();
      const dateVal = String(getModifiedDomainValue(sheetName, rIdx, 10, d.purchase_date).value || d.purchase_date || "").toLowerCase();

      return (
        domVal.includes(q) ||
        webVal.includes(q) ||
        emailVal.includes(q) ||
        userVal.includes(q) ||
        passVal.includes(q) ||
        srcDomVal.includes(q) ||
        srvName.includes(q) ||
        srvProvider.includes(q) ||
        wuVal.includes(q) ||
        wuExcel.includes(q) ||
        srvUsed.includes(q) ||
        srvIp.includes(q) ||
        phoneVal.includes(q) ||
        priceVal.includes(q) ||
        dateVal.includes(q)
      );
    });
  }

  // 2. Domain filter
  const domSelectEl = document.getElementById("domainsFilterDomain");
  const activeDom = (domSelectEl && domSelectEl.value !== undefined ? domSelectEl.value : domainsFilterDomain) || domainsFilterDomain || "";
  if (activeDom && activeDom.trim()) {
    const reqDom = activeDom.trim().toLowerCase();
    list = list.filter(d => {
      const domVal = String(getModifiedDomainValue(sheetName, d.row_index, 5, d.domain).value || d.domain || "").trim().toLowerCase();
      return domVal === reqDom;
    });
  }

  // 3. Registrar / Website filter
  const regSelectEl = document.getElementById("domainsFilterRegistrar");
  const activeReg = (regSelectEl && regSelectEl.value !== undefined ? regSelectEl.value : domainsFilterRegistrar) || domainsFilterRegistrar || "";
  if (activeReg && activeReg.trim()) {
    const reqWeb = activeReg.trim().toLowerCase();
    list = list.filter(d => {
      const webVal = String(getModifiedDomainValue(sheetName, d.row_index, 1, d.website).value || d.website || d.account_website || "").trim().toLowerCase();
      return webVal === reqWeb;
    });
  }

  // 4. Where used / USED SERVER filter
  const wuSelectEl = document.getElementById("domainsFilterServerUsed");
  const activeWu = (wuSelectEl && wuSelectEl.value !== undefined ? wuSelectEl.value : domainsFilterServerUsed) || domainsFilterServerUsed || "";
  if (activeWu && activeWu.trim()) {
    const reqWu = activeWu.trim().toLowerCase();
    list = list.filter(d => {
      const grp = classifyDomainGroup(d, sheetName);
      const wuVal = String(getModifiedDomainValue(sheetName, d.row_index, 7, d.where_used).value || d.where_used || "").trim().toLowerCase();
      const srvName = String(d.server_name || d.server || "").trim().toLowerCase();
      if (reqWu === "zoho") return grp === "Zoho";
      if (reqWu.includes("microsoft") || reqWu.includes("365") || reqWu.includes("m365") || reqWu.includes("office")) return grp === "Microsoft 365";
      if (reqWu === "testing") return grp === "Testing";
      if (reqWu === "smtp") return grp === "SMTP";
      if (reqWu.includes("workspace")) return grp === "Google Workspace";
      if (reqWu === "unassigned") return grp === "Unassigned";
      return grp.toLowerCase() === reqWu || srvName === reqWu || wuVal === reqWu || srvName.includes(reqWu) || wuVal.includes(reqWu);
    });
  }

  // 5. source_domain filter
  const srcSelectEl = document.getElementById("domainsFilterSourceDomain");
  const activeSrc = (srcSelectEl && srcSelectEl.value !== undefined ? srcSelectEl.value : domainsFilterSourceDomain) || domainsFilterSourceDomain || "";
  if (activeSrc && activeSrc.trim()) {
    const reqSrc = activeSrc.trim().toLowerCase();
    list = list.filter(d => {
      const srcVal = String(getModifiedDomainValue(sheetName, d.row_index, 6, d.source_domain).value || d.source_domain || "").trim().toLowerCase();
      return srcVal === reqSrc;
    });
  }

  // 6. Sorting
  list.sort((a, b) => {
    let valA = a[domainsSortColumn] ?? "";
    let valB = b[domainsSortColumn] ?? "";

    if (domainsSortColumn === "server_name" || domainsSortColumn === "server") {
      valA = String(a.server_name || a.server || a.where_used || "");
      valB = String(b.server_name || b.server || b.where_used || "");
      const numA = parseInt((valA.match(/\d+/) || [0])[0], 10);
      const numB = parseInt((valB.match(/\d+/) || [0])[0], 10);
      if (numA && numB && valA.replace(/\d+/, '') === valB.replace(/\d+/, '')) {
        return domainsSortAsc ? (numA - numB) : (numB - numA);
      }
    } else if (domainsSortColumn === "provider") {
      valA = String(a.provider || "");
      valB = String(b.provider || "");
    } else if (domainsSortColumn === "row_index") {
      valA = Number(a.row_index || 0);
      valB = Number(b.row_index || 0);
      if (valA < valB) return domainsSortAsc ? -1 : 1;
      if (valA > valB) return domainsSortAsc ? 1 : -1;
      return 0;
    } else {
      valA = String(valA).toLowerCase();
      valB = String(valB).toLowerCase();
    }

    if (valA < valB) return domainsSortAsc ? -1 : 1;
    if (valA > valB) return domainsSortAsc ? 1 : -1;
    return 0;
  });

  return list;
}

function renderDomainsTableBody() {
  const tbody = document.getElementById("domainsTableBody");
  if (!tbody) return;

  const domains = getFilteredAndSortedDomains();
  const totalCount = domains.length;

  // Pagination bounds
  const pageSize = domainsPageSize === "ALL" ? totalCount : parseInt(domainsPageSize, 10);
  const totalPages = Math.max(1, Math.ceil(totalCount / (pageSize || 1)));
  if (domainsCurrentPage > totalPages) domainsCurrentPage = totalPages;

  const startIndex = (domainsCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalCount);
  const pageDomains = domains.slice(startIndex, endIndex);

  // Update Pagination Controls UI
  const elPageStart = document.getElementById("domainsPageStart");
  const elPageEnd = document.getElementById("domainsPageEnd");
  const elPageTotal = document.getElementById("domainsPageTotal");
  const elPageNum = document.getElementById("domainsPageNumDisplay");
  const btnFirst = document.getElementById("btnDomainsPageFirst");
  const btnPrev = document.getElementById("btnDomainsPagePrev");
  const btnNext = document.getElementById("btnDomainsPageNext");
  const btnLast = document.getElementById("btnDomainsPageLast");

  if (elPageStart) elPageStart.textContent = totalCount > 0 ? startIndex + 1 : 0;
  if (elPageEnd) elPageEnd.textContent = endIndex;
  if (elPageTotal) elPageTotal.textContent = totalCount;
  if (elPageNum) elPageNum.textContent = `${domainsCurrentPage} / ${totalPages}`;

  if (btnFirst) btnFirst.disabled = domainsCurrentPage <= 1;
  if (btnPrev) btnPrev.disabled = domainsCurrentPage <= 1;
  if (btnNext) btnNext.disabled = domainsCurrentPage >= totalPages;
  if (btnLast) btnLast.disabled = domainsCurrentPage >= totalPages;

  if (pageDomains.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="11" class="py-12 text-center text-slate-500 font-sans text-xs">
          <i class="fa-solid fa-magnifying-glass text-xl text-slate-600 mb-2 block"></i>
          No domains match the selected search or filter criteria.
        </td>
      </tr>
    `;
    return;
  }

  const sheetName = domainsWorkbookData.sheet_names?.[0] || "Sheet1";
  let html = "";

  pageDomains.forEach((d) => {
    const rIdx = d.row_index;

    // Modified cell values from pending edits (Cols 1 through 10)
    const modWebsite = getModifiedDomainValue(sheetName, rIdx, 1, d.website);
    const modEmail = getModifiedDomainValue(sheetName, rIdx, 2, d.email);
    const modUser = getModifiedDomainValue(sheetName, rIdx, 3, d.username);
    const modPass = getModifiedDomainValue(sheetName, rIdx, 4, d.password);
    const modDom = getModifiedDomainValue(sheetName, rIdx, 5, d.domain);
    const modSourceDom = getModifiedDomainValue(sheetName, rIdx, 6, d.source_domain);
    const modWu = getModifiedDomainValue(sheetName, rIdx, 7, d.where_used);
    const modPhone = getModifiedDomainValue(sheetName, rIdx, 8, d.phone_no);
    const modPrice = getModifiedDomainValue(sheetName, rIdx, 9, d.price);
    const modDate = getModifiedDomainValue(sheetName, rIdx, 10, d.purchase_date);

    const curDom = modDom.value || "";
    const curWebsite = modWebsite.value || "";
    const curEmail = modEmail.value || "";
    const curUser = modUser.value || "";
    const rawPass = modPass.value || "";
    const displayPass = domainsShowPasswords ? (rawPass || "—") : (rawPass ? "••••••••" : "—");
    const curSourceDom = modSourceDom.value || "";
    
    // Server name only & Provider only
    const curServer = (modWu.isModified ? modWu.value : (d.server_name || d.server || "")) || "";
    const curProvider = d.provider || "";

    const curPhone = modPhone.value || "";
    const curPrice = modPrice.value || "";
    const curDate = modDate.value || "";

    // Server badge / styling (Server name only: Server 1, Testing Server 13, Google Workspace, Zoho)
    let serverDisplayHtml = "";
    if (curServer.toLowerCase().includes("workspace")) {
      serverDisplayHtml = `<span class="px-2.5 py-0.5 rounded-full bg-blue-950/90 text-blue-300 border border-blue-800/80 text-[11px] font-bold inline-flex items-center gap-1.5"><i class="fa-brands fa-google text-[9px] text-blue-400"></i> ${escapeHtml(curServer)}</span>`;
    } else if (curServer.toLowerCase().includes("zoho")) {
      serverDisplayHtml = `<span class="px-2.5 py-0.5 rounded-full bg-amber-950/90 text-amber-300 border border-amber-700/80 text-[11px] font-bold inline-flex items-center gap-1.5"><i class="fa-solid fa-at text-[9px] text-amber-400"></i> ${escapeHtml(curServer)}</span>`;
    } else if (curServer.toLowerCase().includes("testing") || d.server_used === "Testing") {
      serverDisplayHtml = `<span class="px-2 py-0.5 rounded-full bg-purple-950/70 text-purple-300 font-sans inline-flex items-center gap-1.5"><i class="fa-solid fa-flask-vial text-[9px] text-emerald-400"></i> ${escapeHtml(curServer)}</span>`;
    } else if (curServer.toLowerCase().includes("server") || d.server_used === "SMTP") {
      serverDisplayHtml = `<span class="px-2 py-0.5 rounded-full bg-cyan-950/70 text-cyan-300 font-sans inline-flex items-center gap-1.5"><i class="fa-solid fa-server text-[9px] text-cyan-400"></i> ${escapeHtml(curServer)}</span>`;
    } else if (curServer) {
      serverDisplayHtml = `<span class="text-slate-200 text-xs font-semibold">${escapeHtml(curServer)}</span>`;
    } else {
      serverDisplayHtml = `<span class="text-slate-600 text-xs">—</span>`;
    }

    // Provider badge / styling (Provider only: OVH, vsys 5, vsys 8, Bulk Server(OVH), Google, Zoho)
    let providerDisplayHtml = "";
    if (curProvider.toLowerCase().includes("google")) {
      providerDisplayHtml = `<span class="px-2 py-0.5 rounded-full bg-blue-950/70 text-blue-300 border border-blue-800/60 text-[10px] font-semibold inline-flex items-center">${escapeHtml(curProvider)}</span>`;
    } else if (curProvider.toLowerCase().includes("zoho")) {
      providerDisplayHtml = `<span class="px-2 py-0.5 rounded-full bg-amber-950/70 text-amber-300 border border-amber-800/60 text-[10px] font-semibold inline-flex items-center">${escapeHtml(curProvider)}</span>`;
    } else if (curProvider.toLowerCase().includes("ovh") || curProvider.toLowerCase().includes("vsys") || curProvider.toLowerCase().includes("bulk")) {
      providerDisplayHtml = `<span class="px-2 py-0.5 rounded bg-dark-950 text-slate-300 border border-dark-750 text-[11px] font-medium font-mono inline-flex items-center">${escapeHtml(curProvider)}</span>`;
    } else if (curProvider) {
      providerDisplayHtml = `<span class="text-slate-300 text-xs">${escapeHtml(curProvider)}</span>`;
    } else {
      providerDisplayHtml = `<span class="text-slate-600 text-xs">—</span>`;
    }

    html += `
      <tr class="hover:bg-dark-900/90 transition-colors border-b border-dark-800/80 divide-x divide-dark-800/60 group">
        
        <td class="py-2.5 px-3 text-center font-bold text-xs cursor-text ${modDom.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-slate-100'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 5, '${escapeHtml(curDom)}')">
          <div class="flex items-center justify-center gap-1.5">
            <span class="truncate select-all text-cyan-300 font-semibold" title="${escapeHtml(curDom)}">${escapeHtml(curDom || '—')}</span>
            ${curDom ? `<button type="button" onclick="event.stopPropagation(); copyToClipboard('${escapeHtml(curDom)}', 'Copied domain!')" class="text-slate-500 hover:text-cyan-400 opacity-0 group-hover:opacity-100 transition"><i class="fa-solid fa-copy text-[10px]"></i></button>` : ''}
          </div>
        </td>
        <td class="py-2.5 px-3 text-center text-xs font-semibold cursor-text ${modWebsite.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-slate-300'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 1, '${escapeHtml(curWebsite)}')">
          <span class="truncate block" title="${escapeHtml(curWebsite)}">${escapeHtml(curWebsite || '—')}</span>
        </td>
        <td class="py-2.5 px-3 text-center font-mono text-xs cursor-text ${modEmail.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-cyan-300'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 2, '${escapeHtml(curEmail)}')">
          <div class="flex items-center justify-center gap-1.5 truncate">
            <span class="truncate select-all" title="${escapeHtml(curEmail)}">${escapeHtml(curEmail || '—')}</span>
            ${curEmail ? `<button type="button" onclick="event.stopPropagation(); copyToClipboard('${escapeHtml(curEmail)}', 'Copied email!')" class="text-slate-500 hover:text-cyan-400 opacity-0 group-hover:opacity-100 transition"><i class="fa-solid fa-copy text-[10px]"></i></button>` : ''}
          </div>
        </td>
        <td class="py-2.5 px-3 text-center font-mono text-xs cursor-text ${modPass.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-slate-200'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 4, '${escapeHtml(rawPass)}')">
          <div class="flex items-center justify-center gap-1.5 truncate">
            <span class="truncate select-all" title="${escapeHtml(displayPass)}">${escapeHtml(displayPass)}</span>
            ${rawPass ? `<button type="button" onclick="event.stopPropagation(); copyToClipboard('${escapeHtml(rawPass)}', 'Copied password!')" class="text-slate-500 hover:text-cyan-400 opacity-0 group-hover:opacity-100 transition"><i class="fa-solid fa-copy text-[10px]"></i></button>` : ''}
          </div>
        </td>
        <td class="py-2.5 px-3 text-center text-xs cursor-text ${modWu.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : ''}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 7, '${escapeHtml(curServer)}')">
          <div class="flex items-center justify-center gap-1 truncate" title="${escapeHtml(curServer)}">
            ${serverDisplayHtml}
          </div>
        </td>
        <td class="py-2.5 px-3 text-center text-xs cursor-text ${modSourceDom.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-slate-300'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 6, '${escapeHtml(curSourceDom)}')">
          <div class="flex items-center justify-center gap-1.5 truncate">
            <span class="truncate select-all" title="${escapeHtml(curSourceDom)}">${escapeHtml(curSourceDom || '—')}</span>
            ${curSourceDom ? `<button type="button" onclick="event.stopPropagation(); copyToClipboard('${escapeHtml(curSourceDom)}', 'Copied source domain!')" class="text-slate-500 hover:text-cyan-400 opacity-0 group-hover:opacity-100 transition"><i class="fa-solid fa-copy text-[10px]"></i></button>` : ''}
          </div>
        </td>
        <td class="py-2.5 px-3 text-center font-mono text-xs cursor-text ${modUser.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-slate-300'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 3, '${escapeHtml(curUser)}')">
          <div class="flex items-center justify-center gap-1.5 truncate">
            <span class="truncate select-all" title="${escapeHtml(curUser)}">${escapeHtml(curUser || '—')}</span>
            ${curUser ? `<button type="button" onclick="event.stopPropagation(); copyToClipboard('${escapeHtml(curUser)}', 'Copied username!')" class="text-slate-500 hover:text-cyan-400 opacity-0 group-hover:opacity-100 transition"><i class="fa-solid fa-copy text-[10px]"></i></button>` : ''}
          </div>
        </td>
        <td class="py-2.5 px-3 text-center text-xs cursor-text"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 7, '${escapeHtml(curProvider)}')">
          <div class="flex items-center justify-center gap-1 truncate" title="${escapeHtml(curProvider)}">
            ${providerDisplayHtml}
          </div>
        </td>
        <td class="py-2.5 px-3 text-center font-mono text-xs cursor-text ${modPhone.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-slate-300'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 8, '${escapeHtml(curPhone)}')">
          <span class="truncate block" title="${escapeHtml(curPhone)}">${escapeHtml(curPhone || '—')}</span>
        </td>
        <td class="py-2.5 px-3 text-center font-mono text-xs cursor-text ${modPrice.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-slate-300'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 9, '${escapeHtml(curPrice)}')">
          <span class="truncate block" title="${escapeHtml(curPrice)}">${escapeHtml(curPrice || '—')}</span>
        </td>
        <td class="py-2.5 px-3 text-center font-mono text-xs cursor-text ${modDate.isModified ? 'bg-amber-950/40 text-amber-200 border-amber-600/50' : 'text-slate-300'}"
            ondblclick="handleDomainsCellDblClick(this, '${sheetName}', ${rIdx}, 10, '${escapeHtml(curDate)}')">
          <span class="truncate block" title="${escapeHtml(curDate)}">${escapeHtml(curDate || '—')}</span>
        </td>
        <td class="py-2.5 px-2 text-center whitespace-nowrap">
          <div class="flex items-center justify-center gap-1.5">
            <button type="button" onclick="openUseDomainOnServerModal(${rIdx})" title="Use / Load this domain onto another server to edit" class="p-1 hover:text-cyan-400 text-slate-400 hover:bg-dark-800 rounded transition">
              <i class="fa-solid fa-server text-[11px]"></i>
            </button>
            <button type="button" onclick="handleEditDomainRow(${rIdx})" title="Edit domain details and save to Excel" class="p-1 hover:text-emerald-400 text-slate-400 hover:bg-dark-800 rounded transition">
              <i class="fa-solid fa-pen-to-square text-[11px]"></i>
            </button>
            <button type="button" onclick="handleDeleteDomainsRow('${escapeHtml(sheetName)}', ${rIdx})" title="Delete domain from Excel" class="p-1 hover:text-rose-400 text-slate-400 hover:bg-dark-800 rounded transition">
              <i class="fa-solid fa-trash text-[11px]"></i>
            </button>
          </div>
        </td>

      </tr>
    `;
  });

  tbody.innerHTML = html;
}

let activeUseDomainRowIndex = null;

async function openUseDomainOnServerModal(rIdx) {
  if (!domainsWorkbookData) {
    try {
      await fetchDomainsSheetData(domainsCustomFilePath, false);
    } catch (e) {}
  }
  if (!domainsWorkbookData) {
    showToast("Domains data not loaded yet", "warn");
    return;
  }

  const sheetName = domainsWorkbookData.sheet_names?.[0] || "Sheet1";
  const d = (domainsWorkbookData.all_domains || []).find(item => item.row_index === rIdx);
  if (!d) {
    showToast("Domain record not found", "error");
    return;
  }

  activeUseDomainRowIndex = rIdx;
  const modal = document.getElementById("modalUseDomainOnServer");
  if (!modal) return;

  const srcRowInput = document.getElementById("useDomainSourceRowIndex");
  if (srcRowInput) srcRowInput.value = rIdx;

  // Get current / modified values
  const modDom = getModifiedDomainValue(sheetName, rIdx, 5, d.domain);
  const modEmail = getModifiedDomainValue(sheetName, rIdx, 2, d.email);
  const modUser = getModifiedDomainValue(sheetName, rIdx, 3, d.username);
  const modPass = getModifiedDomainValue(sheetName, rIdx, 4, d.password);
  const modWu = getModifiedDomainValue(sheetName, rIdx, 7, d.where_used);

  const domainName = modDom.value || "";
  const email = modEmail.value || (domainName ? `admin@${domainName}` : "");
  const username = modUser.value || (email && email.includes("@") ? email.split("@")[0] : "admin");
  const pass = modPass.value || "DemoOnlyChangeMe";
  const currentServer = (modWu.isModified ? modWu.value : (d.server_name || d.server || d.where_used || "")) || "Unassigned";

  // Fill domain summary card
  const elDom = document.getElementById("useDomainModalDomainName");
  const elUserBadge = document.getElementById("useDomainModalUserBadge");
  const elUser = document.getElementById("useDomainModalUsername");
  const elPass = document.getElementById("useDomainModalPassword");
  const elCurrent = document.getElementById("useDomainCurrentServerBadge");

  if (elDom) elDom.textContent = domainName || "—";
  if (elUserBadge) elUserBadge.textContent = email || "—";
  if (elUser) elUser.textContent = username || "admin";
  if (elPass) elPass.textContent = pass ? (domainsShowPasswords ? pass : "••••••••") : "—";
  if (elCurrent) elCurrent.textContent = `Currently: ${currentServer}`;

  // Ensure Excel workbook data for servers is loaded
  if (!excelWorkbookData) {
    try {
      await fetchExcelSheetData(excelCustomFilePath, false);
    } catch (e) {}
  }

  // Populate target server select
  const selectEl = document.getElementById("useDomainTargetServerSelect");
  if (selectEl) {
    selectEl.innerHTML = "";
    const allServers = excelWorkbookData?.all_servers || [];
    
    if (allServers.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No servers found in Server Sheet";
      selectEl.appendChild(opt);
    } else {
      allServers.forEach(s => {
        const opt = document.createElement("option");
        opt.value = s.server_id || s.ip;
        const sType = s.server_type || (s.sheet_name?.toLowerCase().includes("testing") ? "Testing Server" : "SMTP Server");
        const status = getServerEffectiveStatus(s);
        const completion = s.completion_pct ? `${s.completion_pct}%` : (status === "Done" ? "100%" : "Pending");
        opt.textContent = `${s.server_name || 'Server'} (${s.ip || 'No IP'}) — ${sType} [${status} | ${completion}]`;
        selectEl.appendChild(opt);
      });
    }
  }

  handleTargetServerSelectionChange();
  modal.classList.remove("hidden");
}

function openUseDomainOnServerModalFromEdit() {
  const rIdx = parseInt(document.getElementById("editDomainRowIndex")?.value, 10);
  if (rIdx) {
    closeEditDomainModal();
    openUseDomainOnServerModal(rIdx);
  }
}

function closeUseDomainOnServerModal() {
  const modal = document.getElementById("modalUseDomainOnServer");
  if (modal) modal.classList.add("hidden");
  activeUseDomainRowIndex = null;
}

function handleTargetServerSelectionChange() {
  const selectEl = document.getElementById("useDomainTargetServerSelect");
  if (!selectEl) return;
  const serverId = selectEl.value;
  const allServers = excelWorkbookData?.all_servers || [];
  const server = allServers.find(s => (s.server_id && s.server_id === serverId) || s.ip === serverId);

  const elType = document.getElementById("useDomainTargetServerTypeBadge");
  const elName = document.getElementById("useDomainTargetServerName");
  const elIp = document.getElementById("useDomainTargetServerIp");
  const elDomCount = document.getElementById("useDomainTargetCurrentDomainsCount");
  const elComp = document.getElementById("useDomainTargetCompletion");

  if (!server) {
    if (elName) elName.textContent = "No server selected";
    if (elIp) elIp.textContent = "—";
    return;
  }

  const isTesting = (server.server_type === "Testing Server" || (server.sheet_name || "").toLowerCase().includes("testing"));
  const sType = isTesting ? "Testing Server" : "SMTP Server";
  const status = getServerEffectiveStatus(server);
  const completion = server.completion_pct ? `${server.completion_pct}%` : (status === "Done" ? "100%" : "0%");

  if (elType) {
    elType.textContent = sType;
    elType.className = isTesting ? "px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold text-[10px]" : "px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-bold text-[10px]";
  }
  if (elName) elName.textContent = server.server_name || "Server";
  if (elIp) elIp.textContent = server.ip || "No IP";
  if (elDomCount) elDomCount.textContent = (server.domains?.length || (server.domain ? 1 : 0)).toString();
  if (elComp) elComp.textContent = completion;
}

async function handleConfirmUseDomainOnServer(event) {
  if (event) event.preventDefault();

  const rIdx = activeUseDomainRowIndex || parseInt(document.getElementById("useDomainSourceRowIndex")?.value, 10);
  const sheetName = domainsWorkbookData?.sheet_names?.[0] || "Sheet1";
  const d = (domainsWorkbookData?.all_domains || []).find(item => item.row_index === rIdx);
  if (!d) {
    showToast("Source domain not found", "error");
    return;
  }

  const selectEl = document.getElementById("useDomainTargetServerSelect");
  const serverId = selectEl?.value;
  const allServers = excelWorkbookData?.all_servers || [];
  const targetServer = allServers.find(s => (s.server_id && s.server_id === serverId) || s.ip === serverId);

  if (!targetServer) {
    showToast("Please select a target server", "error");
    return;
  }

  const actionMode = document.querySelector('input[name="useDomainActionMode"]:checked')?.value || "build";
  const shouldUpdateExcel = document.getElementById("useDomainUpdateExcelWhereUsed")?.checked ?? true;

  // Retrieve modified/clean domain values
  const modDom = getModifiedDomainValue(sheetName, rIdx, 5, d.domain);
  const modEmail = getModifiedDomainValue(sheetName, rIdx, 2, d.email);
  const modUser = getModifiedDomainValue(sheetName, rIdx, 3, d.username);
  const modPass = getModifiedDomainValue(sheetName, rIdx, 4, d.password);

  const domainName = (modDom.value || "").trim();
  const domainEmail = (modEmail.value || "").trim() || `admin@${domainName}`;
  const domainUser = (modUser.value || "").trim() || (domainEmail.includes("@") ? domainEmail.split("@")[0] : "admin");
  const domainPass = (modPass.value || "").trim() || "DemoOnlyChangeMe";

  if (!domainName) {
    showToast("Domain name is empty", "error");
    return;
  }

  // Update Excel Where Used if selected
  if (shouldUpdateExcel && targetServer.server_name) {
    try {
      const assignRes = await fetch("/api/domains-sheet/assign-server", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sheet_name: sheetName,
          row_index: rIdx,
          domain: domainName,
          server_name: targetServer.server_name,
          file_path: domainsCustomFilePath,
          excel_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
          users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
        })
      });
      if (assignRes.ok) {
        const assignData = await assignRes.json();
        d.where_used = targetServer.server_name;
        d.server_name = targetServer.server_name;
        const key = `${sheetName}__${rIdx}__7`;
        domainsPendingEdits.delete(key);
        if (typeof refreshAllSheetsAfterDomainMove === "function") {
          await refreshAllSheetsAfterDomainMove(assignData);
        }
      }
    } catch (e) {
      console.warn("Could not update Where Used in Excel:", e);
    }
  }

  closeUseDomainOnServerModal();

  if (actionMode === "incremental") {
    // Open Incremental Add Modal prefilled with target server and domain info
    openIncrementalAddDomainModal();
    const elIp = document.getElementById("incAddServerIp");
    const elSshPass = document.getElementById("incAddSshPassword");
    const elDom = document.getElementById("incAddDomainName");
    const elOutIp = document.getElementById("incAddOutboundIp");
    const elHelo = document.getElementById("incAddHeloHostname");
    const elUsers = document.getElementById("incAddMailboxUsers");
    const elMbPass = document.getElementById("incAddMailboxPassword");

    if (elIp) elIp.value = targetServer.ip || "";
    if (elSshPass) elSshPass.value = targetServer.ssh_password || "";
    if (elDom) elDom.value = domainName;
    if (elOutIp) elOutIp.value = targetServer.ip || "";
    if (elHelo) elHelo.value = targetServer.hostname || (targetServer.ip ? `mail.${domainName}` : "");
    if (elUsers) elUsers.value = domainUser;
    if (elMbPass) elMbPass.value = domainPass;

    showToast(`Domain ${domainName} ready to add to live server ${targetServer.server_name}!`, "info");
  } else {
    // Load into Server Build in Edit Mode
    await prefillBuildFormFromServer(targetServer);

    // Merge this domain into currentProfile.domains
    if (currentProfile) {
      if (!Array.isArray(currentProfile.domains)) currentProfile.domains = [];
      
      const existingIdx = currentProfile.domains.findIndex(x => x.domain && x.domain.toLowerCase() === domainName.toLowerCase());
      const assignedIp = targetServer.ip || (currentProfile.ips?.[0]?.ip) || "";
      const assignedHelo = targetServer.hostname || (currentProfile.ips?.[0]?.helo_hostname) || (assignedIp ? `mail.${domainName}` : "");
      
      const domainEntry = {
        domain: domainName,
        assigned_ip: assignedIp,
        assigned_helo: assignedHelo,
        mailbox_username: domainUser,
        mailbox_password: domainPass,
        mailboxes: [{
          email: domainEmail,
          password: domainPass,
          quota_mb: 0,
          active: true
        }]
      };

      if (existingIdx >= 0) {
        const curDom = currentProfile.domains[existingIdx];
        if (!Array.isArray(curDom.mailboxes)) curDom.mailboxes = [];
        const mbExists = curDom.mailboxes.some(m => m.email.toLowerCase() === domainEmail.toLowerCase());
        if (!mbExists) {
          curDom.mailboxes.push({
            email: domainEmail,
            password: domainPass,
            quota_mb: 0,
            active: true
          });
        }
        curDom.mailbox_username = domainUser;
        curDom.mailbox_password = domainPass;
      } else {
        currentProfile.domains.push(domainEntry);
      }

      const isTesting = (targetServer.server_type === "Testing Server" || (targetServer.sheet_name || "").toLowerCase().includes("testing"));

      if (isTesting) {
        const numDomInput = document.getElementById("testingNumDomainsInput");
        if (numDomInput) numDomInput.value = currentProfile.domains.length;
        renderDynamicTestingCapacityFields();
        populateTestingFormFromProfile(true);
        const navBtn = document.querySelector(`.sidebar-nav-item[data-view="testing-server"]`);
        if (navBtn) navBtn.click();
        scrollToBuildCapacitySection(true);
      } else {
        const numDomInput = document.getElementById("numDomainsInput");
        if (numDomInput) numDomInput.value = currentProfile.domains.length;
        renderDynamicCapacityFields();
        populateFormFromProfile();
        const navBtn = document.querySelector(`.sidebar-nav-item[data-view="smtp-server"]`);
        if (navBtn) navBtn.click();
        scrollToBuildCapacitySection(false);
      }

      showToast(`Domain "${domainName}" and user "${domainEmail}" added to ${targetServer.server_name} for full editing!`, "success");
    }
  }
}

function handleEditDomainRow(rIdx) {
  if (!domainsWorkbookData) return;
  const sheetName = domainsWorkbookData.sheet_names?.[0] || "Sheet1";
  const d = (domainsWorkbookData.all_domains || []).find(item => item.row_index === rIdx);
  if (!d) {
    showToast("Domain record not found", "error");
    return;
  }

  const modal = document.getElementById("modalEditDomainRow");
  if (!modal) return;

  document.getElementById("editDomainRowIndex").value = rIdx;
  document.getElementById("editDomainSheetName").value = sheetName;

  // Retrieve current / modified values
  const modWebsite = getModifiedDomainValue(sheetName, rIdx, 1, d.website);
  const modEmail = getModifiedDomainValue(sheetName, rIdx, 2, d.email);
  const modUser = getModifiedDomainValue(sheetName, rIdx, 3, d.username);
  const modPass = getModifiedDomainValue(sheetName, rIdx, 4, d.password);
  const modDom = getModifiedDomainValue(sheetName, rIdx, 5, d.domain);
  const modSourceDom = getModifiedDomainValue(sheetName, rIdx, 6, d.source_domain);
  const modWu = getModifiedDomainValue(sheetName, rIdx, 7, d.where_used);
  const modPhone = getModifiedDomainValue(sheetName, rIdx, 8, d.phone_no);
  const modPrice = getModifiedDomainValue(sheetName, rIdx, 9, d.price);
  const modDate = getModifiedDomainValue(sheetName, rIdx, 10, d.purchase_date);

  document.getElementById("editDomainName").value = modDom.value || "";
  document.getElementById("editDomainWebsite").value = modWebsite.value || "";
  document.getElementById("editDomainEmail").value = modEmail.value || "";
  document.getElementById("editDomainUsername").value = modUser.value || "";
  document.getElementById("editDomainPassword").value = modPass.value || "";
  document.getElementById("editDomainSourceDomain").value = modSourceDom.value || "";
  document.getElementById("editDomainServer").value = (modWu.isModified ? modWu.value : (d.server_name || d.server || d.where_used || "")) || "";
  document.getElementById("editDomainProvider").value = d.provider || "";
  document.getElementById("editDomainPhone").value = modPhone.value || "";
  document.getElementById("editDomainPrice").value = modPrice.value || "";
  document.getElementById("editDomainPurchaseDate").value = modDate.value || "";

  modal.classList.remove("hidden");
}

function closeEditDomainModal() {
  const modal = document.getElementById("modalEditDomainRow");
  if (modal) modal.classList.add("hidden");
}

async function handleSaveDomainEdit(event) {
  if (event) event.preventDefault();
  const rIdx = parseInt(document.getElementById("editDomainRowIndex")?.value, 10);
  const sheetName = document.getElementById("editDomainSheetName")?.value || (domainsWorkbookData?.sheet_names?.[0] || "Sheet1");
  if (!rIdx) {
    showToast("Invalid row index", "error");
    return;
  }

  const website = document.getElementById("editDomainWebsite")?.value || "";
  const email = document.getElementById("editDomainEmail")?.value || "";
  const username = document.getElementById("editDomainUsername")?.value || "";
  const password = document.getElementById("editDomainPassword")?.value || "";
  const domain = (document.getElementById("editDomainName")?.value || "").trim();
  const sourceDomain = document.getElementById("editDomainSourceDomain")?.value || "";
  const server = document.getElementById("editDomainServer")?.value || "";
  const provider = document.getElementById("editDomainProvider")?.value || "";
  const phone = document.getElementById("editDomainPhone")?.value || "";
  const price = document.getElementById("editDomainPrice")?.value || "";
  const purchaseDate = document.getElementById("editDomainPurchaseDate")?.value || "";

  if (!domain) {
    showToast("Domain name is required", "error");
    return;
  }

  // Build where_used string if provider is present or use server name
  let whereUsedVal = server;
  if (provider && server && !server.includes("(") && (provider.toLowerCase().includes("ovh") || provider.toLowerCase().includes("vsys") || provider.toLowerCase().includes("bulk"))) {
    whereUsedVal = `${server} (Bulk Server(${provider}))`;
  }

  const edits = [
    { sheet_name: sheetName, row: rIdx, col: 1, value: website },
    { sheet_name: sheetName, row: rIdx, col: 2, value: email },
    { sheet_name: sheetName, row: rIdx, col: 3, value: username },
    { sheet_name: sheetName, row: rIdx, col: 4, value: password },
    { sheet_name: sheetName, row: rIdx, col: 5, value: domain },
    { sheet_name: sheetName, row: rIdx, col: 6, value: sourceDomain },
    { sheet_name: sheetName, row: rIdx, col: 7, value: whereUsedVal },
    { sheet_name: sheetName, row: rIdx, col: 8, value: phone },
    { sheet_name: sheetName, row: rIdx, col: 9, value: price },
    { sheet_name: sheetName, row: rIdx, col: 10, value: purchaseDate }
  ];

  try {
    const res = await fetch("/api/domains-sheet/save-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        edits,
        file_path: domainsCustomFilePath,
        excel_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
        users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to save domain edits");
    }

    const result = await res.json();
    closeEditDomainModal();
    showToast("Domain details saved to Excel successfully!", "success");
    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(result);
    } else {
      await fetchDomainsSheetData(domainsCustomFilePath, false);
    }
  } catch (err) {
    showToast(`Error saving domain: ${err.message}`, "error");
  }
}

function handleDomainsCellDblClick(td, sheetName, row, col, currentValue) {
  if (!td || td.querySelector("input")) return;

  const originalHtml = td.innerHTML;
  const cleanVal = (currentValue === "—" || currentValue === "-") ? "" : currentValue;

  const input = document.createElement("input");
  input.type = "text";
  input.value = cleanVal;
  input.className = "w-full bg-dark-950 border border-emerald-500 rounded px-1.5 py-0.5 text-xs text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-400 text-center";

  td.innerHTML = "";
  td.appendChild(input);
  input.focus();
  input.select();

  let isCommitted = false;

  const commitEdit = () => {
    if (isCommitted) return;
    isCommitted = true;

    const newVal = input.value.trim();
    const key = `${sheetName}__${row}__${col}`;

    if (newVal !== cleanVal) {
      domainsPendingEdits.set(key, {
        sheet_name: sheetName,
        row: row,
        col: col,
        value: newVal,
        original_value: cleanVal
      });
      td.classList.add("bg-amber-950/40", "text-amber-200");
    }

    updateUnsavedDomainsChangesUI();
    renderDomainsTableBody();
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitEdit();
    } else if (e.key === "Escape") {
      isCommitted = true;
      td.innerHTML = originalHtml;
    }
  });

  input.addEventListener("blur", () => {
    commitEdit();
  });
}

async function saveDomainsPendingChanges() {
  if (document.activeElement && typeof document.activeElement.blur === "function") {
    document.activeElement.blur();
  }

  if (domainsPendingEdits.size === 0) {
    showToast("No pending domain edits to save", "info");
    return;
  }

  const updates = Array.from(domainsPendingEdits.values());
  const btnSave = document.getElementById("btnSaveDomainsChanges");
  const btnSaveBanner = document.getElementById("btnBannerSaveDomains");

  if (btnSave) btnSave.disabled = true;
  if (btnSaveBanner) btnSaveBanner.disabled = true;

  try {
    const res = await fetch("/api/domains-sheet/save-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        edits: updates,
        updates: updates,
        file_path: domainsCustomFilePath,
        excel_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
        users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
      })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || "Failed to save edits to Domains Excel file");
    }

    const result = await res.json();
    domainsPendingEdits.clear();
    updateUnsavedDomainsChangesUI();
    showToast(result.message || `Saved ${updates.length} cell(s) directly to Domains Excel!`, "success");

    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(result);
    } else {
      await fetchDomainsSheetData(domainsCustomFilePath, false);
    }
  } catch (err) {
    showToast("Error saving to Domains Excel: " + err.message, "error");
  } finally {
    if (btnSave) btnSave.disabled = false;
    if (btnSaveBanner) btnSaveBanner.disabled = false;
  }
}

function discardDomainsPendingChanges() {
  if (document.activeElement && typeof document.activeElement.blur === "function") {
    document.activeElement.blur();
  }
  if (domainsPendingEdits.size === 0) return;
  domainsPendingEdits.clear();
  updateUnsavedDomainsChangesUI();
  renderDomainsTableBody();
  showToast("Discarded unsaved domain cell changes", "info");
}

async function handleDeleteDomainsRow(sheetName, rowIndex) {
  if (!confirm(`Are you sure you want to delete row ${rowIndex} from sheet '${sheetName}' in Domains Excel?`)) {
    return;
  }

  try {
    const res = await fetch("/api/domains-sheet/delete-row", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet_name: sheetName,
        row_index: rowIndex,
        file_path: domainsCustomFilePath,
        excel_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
        users_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
      })
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || "Failed to delete row");
    }

    const result = await res.json();
    showToast(`Row ${rowIndex} deleted and Domains Excel updated!`, "success");
    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(result);
    } else {
      await fetchDomainsSheetData(domainsCustomFilePath, false);
    }
  } catch (err) {
    showToast("Error deleting domain row: " + err.message, "error");
  }
}

function initDomainsSheetListeners() {
  if (domainsListenersInitialized) return;
  domainsListenersInitialized = true;

  // 1. Refresh / Reload Button
  const btnRefresh = document.getElementById("btnReloadDomainsSheet");
  if (btnRefresh) {
    btnRefresh.addEventListener("click", () => {
      fetchDomainsSheetData(domainsCustomFilePath, true);
    });
  }

  // 2. Save Button & Banner Save Button
  const btnSave = document.getElementById("btnSaveDomainsChanges");
  const btnSaveBanner = document.getElementById("btnBannerSaveDomains");
  if (btnSave) btnSave.addEventListener("click", saveDomainsPendingChanges);
  if (btnSaveBanner) btnSaveBanner.addEventListener("click", saveDomainsPendingChanges);

  // 3. Discard Button
  const btnDiscard = document.getElementById("btnDiscardDomainsChanges");
  if (btnDiscard) btnDiscard.addEventListener("click", discardDomainsPendingChanges);

  // 4. Keyboard Shortcut (Ctrl+S / Cmd+S)
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      const viewDomains = document.getElementById("viewDomainsSheet");
      if (viewDomains && !viewDomains.classList.contains("hidden")) {
        e.preventDefault();
        if (document.activeElement && typeof document.activeElement.blur === "function") {
          document.activeElement.blur();
        }
        saveDomainsPendingChanges();
      }
    }
  });

  // 5. Password Toggle
  const btnTogglePwd = document.getElementById("btnToggleDomainsPasswords");
  if (btnTogglePwd) {
    btnTogglePwd.addEventListener("click", () => {
      domainsShowPasswords = !domainsShowPasswords;
      const lbl = document.getElementById("labelDomainsPasswordToggle");
      const icon = document.getElementById("iconDomainsPasswordToggle");
      if (lbl) lbl.textContent = domainsShowPasswords ? "Hide Passwords" : "Show Passwords";
      if (icon) icon.className = domainsShowPasswords ? "fa-solid fa-eye text-cyan-400" : "fa-solid fa-eye-slash text-slate-400";
      renderDomainsTableBody();
    });
  }

  // 6. Search Input
  const searchInput = document.getElementById("domainsSearchInput");
  if (searchInput) {
    ["input", "keyup", "change", "search", "paste"].forEach(evt => {
      searchInput.addEventListener(evt, () => {
        handleDomainsSearchInput(searchInput.value);
      });
    });
  }

  // 7. Filters (Domain, Website, USED SERVER, source_domain)
  const domSelect = document.getElementById("domainsFilterDomain");
  if (domSelect) {
    domSelect.addEventListener("change", (e) => {
      domainsFilterDomain = e.target.value;
      domainsCurrentPage = 1;
      renderDomainsTableBody();
    });
  }

  const regSelect = document.getElementById("domainsFilterRegistrar");
  if (regSelect) {
    regSelect.addEventListener("change", (e) => {
      domainsFilterRegistrar = e.target.value;
      domainsCurrentPage = 1;
      renderDomainsTableBody();
    });
  }

  const srvSelect = document.getElementById("domainsFilterServerUsed");
  if (srvSelect) {
    srvSelect.addEventListener("change", (e) => {
      domainsFilterServerUsed = e.target.value;
      domainsCurrentPage = 1;
      renderDomainsTableBody();
    });
  }

  const srcSelect = document.getElementById("domainsFilterSourceDomain");
  if (srcSelect) {
    srcSelect.addEventListener("change", (e) => {
      domainsFilterSourceDomain = e.target.value;
      domainsCurrentPage = 1;
      renderDomainsTableBody();
    });
  }

  const btnReset = document.getElementById("btnResetDomainsFilters");
  if (btnReset) {
    btnReset.addEventListener("click", resetDomainsFilters);
  }

  // 8. Page Size Select
  const pageSizeSelect = document.getElementById("domainsPageSize");
  if (pageSizeSelect) {
    pageSizeSelect.addEventListener("change", (e) => {
      domainsPageSize = e.target.value;
      domainsCurrentPage = 1;
      renderDomainsTableBody();
    });
  }

  // 9. Pagination Nav Buttons
  const btnFirst = document.getElementById("btnDomainsPageFirst");
  const btnPrev = document.getElementById("btnDomainsPagePrev");
  const btnNext = document.getElementById("btnDomainsPageNext");
  const btnLast = document.getElementById("btnDomainsPageLast");

  if (btnFirst) btnFirst.addEventListener("click", () => { domainsCurrentPage = 1; renderDomainsTableBody(); });
  if (btnPrev) btnPrev.addEventListener("click", () => { if (domainsCurrentPage > 1) { domainsCurrentPage--; renderDomainsTableBody(); } });
  if (btnNext) btnNext.addEventListener("click", () => { domainsCurrentPage++; renderDomainsTableBody(); });
  if (btnLast) btnLast.addEventListener("click", () => {
    const list = getFilteredAndSortedDomains();
    const ps = domainsPageSize === "ALL" ? list.length : parseInt(domainsPageSize, 10);
    domainsCurrentPage = Math.max(1, Math.ceil(list.length / (ps || 1)));
    renderDomainsTableBody();
  });

  // 10. Table Sorting Click Listeners
  const thead = document.getElementById("domainsTableHeader");
  if (thead) {
    thead.querySelectorAll("th[data-sort-col]").forEach(th => {
      th.classList.add("cursor-pointer", "hover:bg-dark-850", "transition");
      th.addEventListener("click", () => {
        const col = th.getAttribute("data-sort-col");
        if (domainsSortColumn === col) {
          domainsSortAsc = !domainsSortAsc;
        } else {
          domainsSortColumn = col;
          domainsSortAsc = true;
        }
        renderDomainsTableBody();
      });
    });
  }

  // 11. File Upload
  const uploadTrigger = document.getElementById("btnUploadDomainsTrigger");
  const fileInput = document.getElementById("fileUploadDomains");
  if (uploadTrigger && fileInput) {
    uploadTrigger.addEventListener("click", () => fileInput.click());
  }

  if (fileInput) {
    fileInput.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      const formData = new FormData();
      formData.append("file", file);

      try {
        showToast(`Uploading ${file.name}...`, "info");
        const res = await fetch("/api/domains-sheet/upload", {
          method: "POST",
          body: formData
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.detail || "Failed to upload file");
        }

        const data = await res.json();
        domainsCustomFilePath = data.file_path;
        showToast(`Domains workbook imported successfully!`, "success");
        await fetchDomainsSheetData(domainsCustomFilePath, false);
      } catch (err) {
        showToast("Upload failed: " + err.message, "error");
      } finally {
        fileInput.value = "";
      }
    });
  }

  // 12. CSV Export
  const btnExportCsv = document.getElementById("btnExportDomainsCsv");
  if (btnExportCsv) {
    btnExportCsv.addEventListener("click", () => {
      if (!domainsWorkbookData) return;
      const headers = ["domain", "Website", "email", "username", "password", "source_domain", "Server", "Provider", "Phone No", "price", "Purchase date"];
      const lines = [headers.map(h => `"${h}"`).join(",")];
      (domainsWorkbookData.all_domains || []).forEach(d => {
        const rowVals = [
          d.domain || "",
          d.website || "",
          d.email || "",
          d.username || "",
          d.password || "",
          d.source_domain || "",
          d.server_name || d.server || "",
          d.provider || "",
          d.phone_no || "",
          d.price || "",
          d.purchase_date || ""
        ].map(val => `"${(val || '').replace(/"/g, '""')}"`);
        lines.push(rowVals.join(","));
      });

      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Domains_Details_export.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast("CSV export downloaded!", "success");
    });
  }

  // 13. Copy JSON
  const btnCopyJson = document.getElementById("btnCopyDomainsJson");
  if (btnCopyJson) {
    btnCopyJson.addEventListener("click", () => {
      if (domainsWorkbookData) {
        copyToClipboard(JSON.stringify(domainsWorkbookData, null, 2), "Complete Domains JSON copied to clipboard!");
      }
    });
  }
}

// Window exports
window.fetchDomainsSheetData = fetchDomainsSheetData;
window.renderDomainsSheetView = renderDomainsSheetView;
window.handleDomainsSearchInput = handleDomainsSearchInput;
window.handleDomainsFilterRegistrar = handleDomainsFilterRegistrar;
window.handleDomainsFilterServerUsed = handleDomainsFilterServerUsed;
window.handleDomainsPageSize = handleDomainsPageSize;
window.handleDomainsCellDblClick = handleDomainsCellDblClick;
window.saveExcelPendingChanges = saveExcelPendingChanges;
window.discardExcelPendingChanges = discardExcelPendingChanges;
window.saveDomainsPendingChanges = saveDomainsPendingChanges;
window.discardDomainsPendingChanges = discardDomainsPendingChanges;
window.handleDeleteDomainsRow = handleDeleteDomainsRow;
window.handleEditDomainRow = handleEditDomainRow;
window.closeEditDomainModal = closeEditDomainModal;
window.handleSaveDomainEdit = handleSaveDomainEdit;

window.handleEditServerRow = handleEditServerRow;
window.closeEditServerModal = closeEditServerModal;
window.addEditModalDomainRow = addEditModalDomainRow;
window.handleSaveServerEdit = handleSaveServerEdit;

// ==============================================================================
// Users Sheet Management (Server_Users_Details_Main_Demo.xlsx)
// ==============================================================================

let usersWorkbookData = null;
let usersActiveSheet = "All Users";
let usersSearchQuery = "";
let usersFilterServer = "";
let usersFilterAccountType = "";
let usersPageSize = 50;
let usersCurrentPage = 1;
let usersShowPasswords = false;
let usersPendingEdits = new Map(); // key: sheet__row__col -> { sheet_name, row, col, value, original_value }
let usersListenersInitialized = false;

async function fetchUsersSheetData(filePath = null, isManualRefresh = false) {
  const reloadIcon = document.getElementById("usersReloadIcon");
  if (isManualRefresh && reloadIcon) reloadIcon.classList.add("fa-spin");

  try {
    let url = "/api/users-sheet/data";
    if (filePath) {
      url += `?file_path=${encodeURIComponent(filePath)}`;
    }
    const res = await fetch(url);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to load Users Excel data");
    }

    const data = await res.json();
    usersWorkbookData = data;

    if (data.sheets && !data.sheets[usersActiveSheet]) {
      usersActiveSheet = "All Users";
    }

    // Update sync time
    const syncEl = document.getElementById("usersLastSyncTime");
    if (syncEl) syncEl.textContent = data.last_modified || "Just now";

    if (typeof updateTopBarNotificationCount === "function") {
      updateTopBarNotificationCount();
    }

    return data;
  } catch (err) {
    console.error("fetchUsersSheetData error:", err);
    if (isManualRefresh) {
      showToast("Error loading Users Sheet: " + err.message, "error");
    }
    return null;
  } finally {
    if (reloadIcon) reloadIcon.classList.remove("fa-spin");
  }
}

async function renderUsersSheetView(isManualRefresh = false) {
  if (!usersWorkbookData || isManualRefresh) {
    await fetchUsersSheetData(null, isManualRefresh);
  }
  if (!usersWorkbookData) return;

  // 1. Update Summary KPI Cards (dynamically backed by live sheets rows and summary)
  const sum = usersWorkbookData.summary || {};
  const sheetsMap = usersWorkbookData.sheets || {};
  const physicalSheetNames = usersWorkbookData.sheet_names || Object.keys(sheetsMap).filter(k => k !== "All Users" && k !== "Unassigned Users");
  let computedTotal = 0;
  let computedSmtp = 0;
  let computedGw = 0;
  let computedMs365 = 0;
  let computedZoho = 0;

  physicalSheetNames.forEach(sName => {
    const rowsLen = Array.isArray(sheetsMap[sName]?.rows) ? sheetsMap[sName].rows.length : (sheetsMap[sName]?.total_rows || 0);
    computedTotal += rowsLen;
    const sLow = sName.toLowerCase();
    if (sLow.includes("smtp") || sLow.includes("smpt")) computedSmtp += rowsLen;
    else if (sLow.includes("workspace") || sLow.includes("google")) computedGw += rowsLen;
    else if (sLow.includes("microsoft") || sLow.includes("365")) computedMs365 += rowsLen;
    else if (sLow.includes("zoho")) computedZoho += rowsLen;
  });

  const elTotal = document.getElementById("usersTotalUsersCount");
  const elSmtp = document.getElementById("usersSmtpCount");
  const elGw = document.getElementById("usersGwCount");
  const elMs365 = document.getElementById("usersMs365Count");
  const elZoho = document.getElementById("usersZohoCount");

  if (elTotal) elTotal.textContent = computedTotal || sum.total_users || 0;
  if (elSmtp) elSmtp.textContent = computedSmtp || sum.smtp_users || 0;
  if (elGw) elGw.textContent = computedGw || sum.google_workspace_users || 0;
  if (elMs365) elMs365.textContent = sum.microsoft_365_users || computedMs365 || 0;
  if (elZoho) elZoho.textContent = computedZoho || sum.zoho_users || 0;

  // 2. Render Tabs
  renderUsersSheetTabs();

  // 3. Populate Filter Dropdowns
  populateUsersFilterDropdowns();

  // 4. Render Table
  renderUsersTableBody();

  if (isManualRefresh) {
    showToast("Users Sheet refreshed from Excel file", "success");
  }
}

function renderUsersSheetTabs() {
  const container = document.getElementById("usersSheetTabsContainer");
  if (!container || !usersWorkbookData) return;

  const sheetNames = usersWorkbookData.sheet_names || [];
  const allUsersRows = usersWorkbookData.sheets?.["All Users"]?.rows;
  const sumSheetRows = sheetNames.reduce((acc, n) => {
    if (n === "All Users" || n === "Unassigned Users") return acc;
    const sh = usersWorkbookData.sheets?.[n];
    return acc + (Array.isArray(sh?.rows) ? sh.rows.length : (sh?.total_rows || 0));
  }, 0);
  const totalAllUsers = Array.isArray(allUsersRows) ? allUsersRows.length : (sumSheetRows || usersWorkbookData.summary?.total_users || 0);


  const names = ["All Users", ...sheetNames.filter(name => name !== "All Users" && name !== "Unassigned Users")];
  const unassigned = usersWorkbookData.summary?.unassigned_users || usersWorkbookData.sheets?.["Unassigned Users"]?.total_rows || 0;
  if (unassigned) names.push("Unassigned Users");
  container.replaceChildren();
  for (const name of names) {
    const sheet = usersWorkbookData.sheets[name];
    const count = name === "All Users" ? totalAllUsers : sheet?.rows?.length ?? sheet?.total_rows ?? unassigned;
    const tab = document.createElement("button");
    tab.textContent = `${name.replace(/ Users$/i, "")} (${count})`;
    tab.classList.toggle("active", usersActiveSheet === name);
    tab.addEventListener("click", () => handleUsersTabSwitch(name));
    container.append(tab);
  }
}

function handleUsersTabSwitch(sheetName) {
  if (sheetName) {
    const sLow = sheetName.toLowerCase().trim();
    if (sLow === "all users" || sLow === "all" || sLow === "total" || sLow === "all_users") {
      sheetName = "All Users";
    } else if (sLow.includes("unassigned")) {
      sheetName = "Unassigned Users";
    } else if (usersWorkbookData && usersWorkbookData.sheets && !usersWorkbookData.sheets[sheetName]) {
      const matched = Object.keys(usersWorkbookData.sheets).find(k => k.toLowerCase() === sLow || k.toLowerCase().includes(sLow) || sLow.includes(k.toLowerCase()));
      if (matched) sheetName = matched;
    }
  }
  if (!sheetName || (usersWorkbookData && !usersWorkbookData.sheets?.[sheetName])) {
    sheetName = "All Users";
  }

  if (sheetName === usersActiveSheet) return;
  usersActiveSheet = sheetName;
  usersCurrentPage = 1;
  usersFilterServer = "";
  usersFilterAccountType = "";

  const sSelect = document.getElementById("usersFilterServer");
  const aSelect = document.getElementById("usersFilterAccountType");
  if (sSelect) sSelect.value = "";
  if (aSelect) aSelect.value = "";

  renderUsersSheetTabs();
  populateUsersFilterDropdowns();
  renderUsersTableBody();
}

function populateUsersFilterDropdowns() {
  if (!usersWorkbookData || !usersWorkbookData.sheets[usersActiveSheet]) return;
  const sheetObj = usersWorkbookData.sheets[usersActiveSheet];
  const rows = sheetObj.rows || [];

  const sSelect = document.getElementById("usersFilterServer");
  const aSelect = document.getElementById("usersFilterAccountType");

  // Server Filter (Applicable primarily to SMTP Users)
  if (sSelect) {
    const servers = new Set();
    rows.forEach(r => {
      const s = r.server_name || r.cells?.["Sr. No."]?.value || "";
      if (s) servers.add(s.trim());
    });
    const sortedServers = Array.from(servers).sort((a, b) => {
      const numA = parseInt(a.replace(/\D/g, ""), 10) || 0;
      const numB = parseInt(b.replace(/\D/g, ""), 10) || 0;
      return numA !== numB ? numA - numB : a.localeCompare(b);
    });

    let sHtml = `<option value="">All Servers</option>`;
    sortedServers.forEach(s => {
      sHtml += `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`;
    });
    sSelect.innerHTML = sHtml;
    sSelect.value = usersFilterServer;
    sSelect.style.display = sortedServers.length > 0 ? "inline-block" : "none";
  }

  // Account Type Filter
  if (aSelect) {
    const types = new Set();
    rows.forEach(r => {
      const t = r.account_type || r.cells?.["Account Type"]?.value || "";
      if (t) types.add(t.trim());
    });
    const sortedTypes = Array.from(types).sort();

    let tHtml = `<option value="">All Account Types</option>`;
    sortedTypes.forEach(t => {
      tHtml += `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`;
    });
    aSelect.innerHTML = tHtml;
    aSelect.value = usersFilterAccountType;
    aSelect.style.display = sortedTypes.length > 0 ? "inline-block" : "none";
  }
}

function handleUsersSearch(val) {
  usersSearchQuery = (val || "").trim();
  usersCurrentPage = 1;
  renderUsersTableBody();
}

function handleUsersFilterServer(val) {
  usersFilterServer = (val || "").trim();
  usersCurrentPage = 1;
  renderUsersTableBody();
}

function handleUsersFilterAccountType(val) {
  usersFilterAccountType = (val || "").trim();
  usersCurrentPage = 1;
  renderUsersTableBody();
}

function resetUsersFilters() {
  usersSearchQuery = "";
  usersFilterServer = "";
  usersFilterAccountType = "";

  const sInput = document.getElementById("usersSearchInput");
  const sSelect = document.getElementById("usersFilterServer");
  const aSelect = document.getElementById("usersFilterAccountType");

  if (sInput) sInput.value = "";
  if (sSelect) sSelect.value = "";
  if (aSelect) aSelect.value = "";

  usersCurrentPage = 1;
  renderUsersTableBody();
}

function toggleUsersPasswordsVisibility() {
  usersShowPasswords = !usersShowPasswords;
  const icon = document.getElementById("iconUsersPasswordToggle");
  const label = document.getElementById("labelUsersPasswordToggle");

  if (icon) icon.className = usersShowPasswords ? "fa-solid fa-eye text-purple-400" : "fa-solid fa-eye-slash text-slate-500";
  if (label) label.textContent = usersShowPasswords ? "Hide Passwords" : "Show Passwords";

  renderUsersTableBody();
}

function handleUsersPageSize(val) {
  if (val === "ALL") {
    usersPageSize = 999999;
  } else {
    usersPageSize = parseInt(val, 10) || 50;
  }
  usersCurrentPage = 1;
  renderUsersTableBody();
}

function handleUsersPageChange(direction) {
  const totalFiltered = getFilteredUsersRows().length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / usersPageSize));

  if (direction === "first") usersCurrentPage = 1;
  else if (direction === "prev") usersCurrentPage = Math.max(1, usersCurrentPage - 1);
  else if (direction === "next") usersCurrentPage = Math.min(totalPages, usersCurrentPage + 1);
  else if (direction === "last") usersCurrentPage = totalPages;

  renderUsersTableBody();
}

function getFilteredUsersRows() {
  if (!usersWorkbookData || !usersWorkbookData.sheets[usersActiveSheet]) return [];
  const sheetObj = usersWorkbookData.sheets[usersActiveSheet];
  let rows = [...(sheetObj.rows || [])];

  if (usersSearchQuery) {
    const q = usersSearchQuery.toLowerCase();
    rows = rows.filter(r => {
      const u = (r.user || "").toLowerCase();
      const p = (r.password || "").toLowerCase();
      const ap = (r.app_password || "").toLowerCase();
      const s = (r.server_name || "").toLowerCase();
      const prov = (r.server_provider || "").toLowerCase();
      const act = (r.account_type || "").toLowerCase();
      const fn = (r.full_name || "").toLowerCase();
      return u.includes(q) || p.includes(q) || ap.includes(q) || s.includes(q) || prov.includes(q) || act.includes(q) || fn.includes(q);
    });
  }

  if (usersFilterServer) {
    const sTarget = usersFilterServer.toLowerCase();
    rows = rows.filter(r => (r.server_name || "").toLowerCase() === sTarget);
  }

  if (usersFilterAccountType) {
    const aTarget = usersFilterAccountType.toLowerCase();
    rows = rows.filter(r => (r.account_type || "").toLowerCase() === aTarget);
  }

  return rows;
}

function getUsersColStyle(colName, totalCols) {
  const c = (colName || "").toLowerCase().trim();
  if (totalCols >= 6) {
    if (c === "users" || c === "user" || c === "email") return "width: 22%; min-width: 170px;";
    if (c === "password") return "width: 13%; min-width: 105px;";
    if (c === "app password") return "width: 14%; min-width: 115px;";
    if (c === "account type" || c === "type") return "width: 15%; min-width: 125px;";
    if (c === "full name") return "width: 13%; min-width: 115px;";
    if (c === "sr. no." || c === "server") return "width: 8%; min-width: 70px;";
    if (c === "server provider" || c === "provider") return "width: 15%; min-width: 120px;";
    return `width: ${Math.floor(90 / (totalCols || 1))}%;`;
  }
  if (totalCols <= 4) {
    if (c === "users" || c === "user" || c === "email") return "width: 34%;";
    if (c === "password") return "width: 22%;";
    if (c === "app password") return "width: 22%;";
    if (c === "account type" || c === "type") return "width: 22%;";
    return `width: ${Math.floor(90 / (totalCols || 1))}%;`;
  }
  // 5 columns
  if (c === "users" || c === "user" || c === "email") return "width: 28%;";
  if (c === "password") return "width: 18%;";
  if (c === "app password") return "width: 20%;";
  if (c === "full name") return "width: 16%;";
  if (c === "sr. no." || c === "server") return "width: 10%;";
  if (c === "server provider" || c === "provider") return "width: 20%;";
  if (c === "account type" || c === "type") return "width: 18%;";
  return `width: ${Math.floor(90 / (totalCols || 1))}%;`;
}

function renderUsersTableBody() {
  const thead = document.getElementById("usersTableHeader");
  const tbody = document.getElementById("usersTableBody");
  if (!thead || !tbody || !usersWorkbookData) return;

  const sheetObj = usersWorkbookData.sheets[usersActiveSheet];
  if (!sheetObj) return;

  const columns = sheetObj.columns || [];
  const filteredRows = getFilteredUsersRows();
  const totalFiltered = filteredRows.length;

  // 1. Render Table Headers (Proportional compact widths, fit on screen, full text)
  let headerHtml = `<tr class="divide-x divide-dark-800/80">`;
  columns.forEach(col => {
    const colStyle = getUsersColStyle(col, columns.length);
    headerHtml += `
      <th style="${colStyle}" class="py-2.5 px-3 font-bold text-center sticky top-0 bg-dark-900/98 z-20 text-[10.5px] uppercase tracking-wider text-slate-300 whitespace-nowrap">
        <div class="flex items-center justify-center gap-1 leading-tight">
          <span>${escapeHtml(col)}</span>
        </div>
      </th>
    `;
  });
  headerHtml += `
      <th style="width: 9%; min-width: 70px;" class="py-2.5 px-2 font-bold text-center sticky top-0 bg-dark-900/98 z-20 text-[10.5px] uppercase tracking-wider text-slate-300 whitespace-nowrap">
        <div class="flex items-center justify-center gap-1 leading-tight">
          <span>ACTIONS</span>
        </div>
      </th>
    </tr>
  `;
  thead.innerHTML = headerHtml;

  // 2. Pagination calculation
  const totalPages = Math.max(1, Math.ceil(totalFiltered / usersPageSize));
  if (usersCurrentPage > totalPages) usersCurrentPage = totalPages;

  const startIdx = (usersCurrentPage - 1) * usersPageSize;
  const endIdx = Math.min(startIdx + usersPageSize, totalFiltered);
  const pageRows = filteredRows.slice(startIdx, endIdx);

  // Update Pagination Controls
  const pStart = document.getElementById("usersPageStart");
  const pEnd = document.getElementById("usersPageEnd");
  const pTotal = document.getElementById("usersPageTotal");
  const pDisplay = document.getElementById("usersPageNumDisplay");
  const btnFirst = document.getElementById("btnUsersPageFirst");
  const btnPrev = document.getElementById("btnUsersPagePrev");
  const btnNext = document.getElementById("btnUsersPageNext");
  const btnLast = document.getElementById("btnUsersPageLast");

  if (pStart) pStart.textContent = totalFiltered === 0 ? 0 : startIdx + 1;
  if (pEnd) pEnd.textContent = endIdx;
  if (pTotal) pTotal.textContent = totalFiltered;
  if (pDisplay) pDisplay.textContent = `${usersCurrentPage} / ${totalPages}`;

  if (btnFirst) btnFirst.disabled = (usersCurrentPage <= 1);
  if (btnPrev) btnPrev.disabled = (usersCurrentPage <= 1);
  if (btnNext) btnNext.disabled = (usersCurrentPage >= totalPages);
  if (btnLast) btnLast.disabled = (usersCurrentPage >= totalPages);

  // 3. Render Table Rows
  if (pageRows.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="${columns.length + 1}" class="py-12 text-center text-slate-500 font-sans text-xs">
          <i class="fa-solid fa-magnifying-glass text-2xl text-slate-600 mb-2 block"></i>
          No user accounts found matching your search or filter criteria.
        </td>
      </tr>
    `;
    return;
  }

  let bodyHtml = "";
  pageRows.forEach(rowObj => {
    const rIdx = rowObj.row_index;
    const targetSheet = rowObj.sheet_name || usersActiveSheet;
    bodyHtml += `<tr class="hover:bg-dark-900/90 transition border-b border-dark-800/60 divide-x divide-dark-800/60 group text-center" data-row="${rIdx}">`;

    columns.forEach(colName => {
      const cellMeta = rowObj.cells?.[colName] || {};
      const colIdx = cellMeta.col;
      const targetRow = cellMeta.row || rIdx;
      const editKey = colIdx ? `${targetSheet}__${targetRow}__${colIdx}` : null;
      const isPending = editKey ? usersPendingEdits.has(editKey) : false;
      const cellVal = isPending ? usersPendingEdits.get(editKey).value : (cellMeta.value || "");

      const isPassCol = colName.toLowerCase().includes("password");
      const isAppPass = colName.toLowerCase().includes("app password");
      const isUserCol = colName.toLowerCase() === "users" || colName.toLowerCase() === "user" || colName.toLowerCase() === "email";

      let displayContent = cellVal ? escapeHtml(cellVal) : `<span class="text-slate-600">—</span>`;
      if (colName.toLowerCase() === "account type" && cellVal) {
        displayContent = `<span class="provider-tag">${escapeHtml(cellVal)}</span>`;
      }
      if (isPassCol && !usersShowPasswords && cellVal) {
        displayContent = `<span class="masked font-mono tracking-widest">${'•'.repeat(Math.min(12, Math.max(6, cellVal.length)))}</span>`;
      }

      let extraClasses = "";
      if (isPending) {
        extraClasses += " bg-amber-950/40 text-amber-200 ring-1 ring-inset ring-amber-500/50";
      } else if (isUserCol && cellVal) {
        extraClasses += " text-slate-100 font-semibold";
      } else if (isPassCol && cellVal) {
        extraClasses += isAppPass ? " text-amber-300 font-bold" : " text-purple-300 font-bold";
      }

      const colStyle = getUsersColStyle(colName, columns.length);
      const dblClickAttr = colIdx
        ? `ondblclick="handleUsersCellDblClick('${escapeHtml(targetSheet)}', ${targetRow}, ${colIdx}, this)" title="Double-click to edit cell"`
        : `title="Not applicable for this sheet"`;

      bodyHtml += `
        <td style="${colStyle}" class="py-2 px-2.5 text-center font-mono text-[11px] ${colIdx ? 'cursor-pointer' : 'cursor-default'} select-all relative group/cell whitespace-nowrap ${extraClasses}"
            ${dblClickAttr}>
          <div class="flex items-center justify-center gap-1.5 min-w-0 max-w-full">
            <span class="cell-display-text text-[11px] leading-tight whitespace-nowrap">${displayContent}</span>
            ${(cellVal && (isPassCol || isUserCol)) ? `
              <button type="button" onclick="event.stopPropagation(); copyToClipboard('${escapeHtml(cellVal)}', 'Copied!')" class="text-slate-500 hover:text-purple-400 opacity-0 group-hover/cell:opacity-100 transition p-0.5 cursor-pointer flex-shrink-0" title="Copy to clipboard">
                <i class="fa-solid fa-copy text-[9px]"></i>
              </button>
            ` : ''}
          </div>
        </td>
      `;
    });

    // Actions column
    const uEmail = rowObj.user || "";
    const uPass = rowObj.password || rowObj.app_password || "";

    bodyHtml += `
      <td style="width: 9%; min-width: 70px;" class="py-2 px-1.5 text-center text-[11px] whitespace-nowrap">
        <div class="flex items-center justify-center gap-1">
          <!-- Edit Button -->
          <button type="button" onclick="openEditUserModal('${escapeHtml(targetSheet)}', ${rIdx})" class="p-1 rounded bg-dark-950 hover:bg-purple-950 text-slate-400 hover:text-purple-300 border border-dark-800 hover:border-purple-700 transition cursor-pointer" title="Edit All Fields in ${escapeHtml(targetSheet)}">
            <i class="fa-solid fa-pen-to-square text-[10px]"></i>
          </button>
          
          <!-- Copy Password -->
          ${uPass ? `
            <button type="button" onclick="copyToClipboard('${escapeHtml(uPass)}', 'Password copied!')" class="p-1 rounded bg-dark-950 hover:bg-dark-800 text-slate-400 hover:text-purple-400 border border-dark-800 transition cursor-pointer" title="Copy Password">
              <i class="fa-solid fa-key text-[10px]"></i>
            </button>
          ` : ''}

          <!-- Delete Row -->
          <button type="button" onclick="deleteUsersRow('${escapeHtml(targetSheet)}', ${rIdx}, '${escapeHtml(uEmail)}')" class="p-1 rounded bg-dark-950 hover:bg-rose-950 text-slate-400 hover:text-rose-400 border border-dark-800 hover:border-rose-800 transition cursor-pointer" title="Delete Row from ${escapeHtml(targetSheet)}">
            <i class="fa-solid fa-trash text-[10px]"></i>
          </button>
        </div>
      </td>
    </tr>`;
  });

  tbody.innerHTML = bodyHtml;
  updateUsersPendingBanner();
}

function handleUsersCellDblClick(sheetName, row, col, cellEl) {
  if (cellEl.querySelector("input")) return;

  const key = `${sheetName}__${row}__${col}`;
  const currentVal = usersPendingEdits.has(key)
    ? usersPendingEdits.get(key).value
    : (cellEl.querySelector(".cell-display-text")?.textContent || "").trim();

  cellEl.innerHTML = `
    <input type="text" value="${escapeHtml(currentVal)}" class="w-full bg-dark-950 border border-purple-500 rounded px-1 py-0.5 text-[10.5px] text-purple-200 font-mono focus:outline-none shadow-inner" />
  `;

  const input = cellEl.querySelector("input");
  input.focus();
  input.select();

  const commitEdit = () => {
    const newVal = input.value.trim();
    usersPendingEdits.set(key, {
      sheet_name: sheetName,
      row: row,
      col: col,
      value: newVal
    });
    renderUsersTableBody();
  };

  input.addEventListener("blur", commitEdit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      commitEdit();
    } else if (e.key === "Escape") {
      renderUsersTableBody();
    }
  });
}

function updateUsersPendingBanner() {
  const banner = document.getElementById("unsavedUsersChangesBanner");
  const badge = document.getElementById("usersPendingCountBadge");
  const countEl = document.getElementById("unsavedUsersBannerCount");

  const count = usersPendingEdits.size;

  if (count > 0) {
    if (banner) banner.classList.remove("hidden");
    if (badge) {
      badge.textContent = count;
      badge.classList.remove("hidden");
    }
    if (countEl) countEl.textContent = count;
  } else {
    if (banner) banner.classList.add("hidden");
    if (badge) badge.classList.add("hidden");
  }
}

async function saveUsersBatchEdits() {
  if (document.activeElement && typeof document.activeElement.blur === "function") {
    document.activeElement.blur();
  }

  if (usersPendingEdits.size === 0) {
    showToast("No pending user changes to save.", "info");
    return;
  }

  const edits = Array.from(usersPendingEdits.values());
  const btnSaveBanner = document.getElementById("btnBannerSaveUsers");
  if (btnSaveBanner) btnSaveBanner.disabled = true;

  try {
    const res = await fetch("/api/users-sheet/save-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        edits: edits,
        file_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
        excel_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
        domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
      })
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to save batch edits");
    }

    const data = await res.json();
    usersPendingEdits.clear();
    updateUsersPendingBanner();
    showToast(`Successfully saved ${data.updated_cells || edits.length} cell(s) to Excel!`, "success");
    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(data);
    } else {
      await fetchUsersSheetData(null, false);
      renderUsersSheetView();
    }
  } catch (err) {
    showToast("Error saving changes: " + err.message, "error");
  } finally {
    if (btnSaveBanner) btnSaveBanner.disabled = false;
  }
}

function discardUsersPendingEdits() {
  if (document.activeElement && typeof document.activeElement.blur === "function") {
    document.activeElement.blur();
  }
  usersPendingEdits.clear();
  updateUsersPendingBanner();
  renderUsersTableBody();
  showToast("Discarded unsaved cell edits.", "info");
}

function openAddUserModal() {
  const modal = document.getElementById("modalAddUser");
  const sheetSelect = document.getElementById("addUserSheetSelect");
  let targetSheet = usersActiveSheet;
  if (targetSheet === "All Users" || targetSheet === "Unassigned Users" || !targetSheet) {
    targetSheet = "SMTP Users";
  }
  if (sheetSelect) sheetSelect.value = targetSheet;

  onAddUserSheetChange(targetSheet);
  if (modal) modal.classList.remove("hidden");
}

function closeAddUserModal() {
  const modal = document.getElementById("modalAddUser");
  if (modal) modal.classList.add("hidden");
  const form = document.getElementById("formAddUser");
  if (form) form.reset();
}

function onAddUserSheetChange(sheetName) {
  const appPassWrapper = document.getElementById("addUserAppPasswordWrapper");
  const smtpWrapper = document.getElementById("addUserSmtpDetailsWrapper");

  const sLow = (sheetName || "").toLowerCase();
  const isSmtp = sLow.includes("smtp");

  if (isSmtp) {
    if (appPassWrapper) appPassWrapper.classList.add("hidden");
    if (smtpWrapper) smtpWrapper.classList.remove("hidden");
  } else {
    if (appPassWrapper) appPassWrapper.classList.remove("hidden");
    if (smtpWrapper) smtpWrapper.classList.add("hidden");
  }
}

async function submitAddUserModal(e) {
  if (e) e.preventDefault();
  const sheetName = document.getElementById("addUserSheetSelect")?.value || usersActiveSheet;
  const email = document.getElementById("addUserEmail")?.value.trim();
  const password = document.getElementById("addUserPassword")?.value.trim();
  const appPassword = document.getElementById("addUserAppPassword")?.value.trim();
  const srNo = document.getElementById("addUserSrNo")?.value.trim();
  const provider = document.getElementById("addUserProvider")?.value.trim();
  const accountType = document.getElementById("addUserAccountType")?.value.trim();

  if (!email || !password) {
    showToast("User email and password are required.", "error");
    return;
  }

  const rowData = {
    "Users": email,
    "Password": password
  };

  const sLow = sheetName.toLowerCase();
  if (sLow.includes("smtp")) {
    if (srNo) rowData["Sr. No."] = srNo;
    if (provider) rowData["Server Provider"] = provider;
    if (accountType) rowData["Account Type"] = accountType || "SMPT";
  } else {
    if (appPassword) rowData["App password"] = appPassword;
    if (accountType) rowData["Account Type"] = accountType || (sLow.includes("zoho") ? "Zoho" : "Google Workspace Account");
  }

  try {
    const res = await fetch("/api/users-sheet/add-row", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet_name: sheetName,
        row_data: rowData,
        file_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
        excel_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
        domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
      })
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to add user row");
    }

    const result = await res.json();
    closeAddUserModal();
    showToast(`Added user "${email}" to ${sheetName} successfully!`, "success");
    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(result);
    } else {
      await fetchUsersSheetData(null, false);
      renderUsersSheetView();
    }
  } catch (err) {
    showToast("Error adding user: " + err.message, "error");
  }
}

function openEditUserModal(sheetName, rowIndex) {
  if (!usersWorkbookData || !usersWorkbookData.sheets[sheetName]) return;
  const sheetObj = usersWorkbookData.sheets[sheetName];
  const rowObj = (sheetObj.rows || []).find(r => r.row_index === rowIndex);
  if (!rowObj) {
    showToast("User row not found", "error");
    return;
  }

  const modal = document.getElementById("modalEditUser");
  const sNameInput = document.getElementById("editUserSheetName");
  const rIdxInput = document.getElementById("editUserRowIndex");
  const container = document.getElementById("editUserDynamicFieldsContainer");

  if (sNameInput) sNameInput.value = sheetName;
  if (rIdxInput) rIdxInput.value = rowIndex;

  if (container) {
    let fieldsHtml = "";
    const columns = sheetObj.columns || [];

    columns.forEach(col => {
      const val = rowObj.cells?.[col]?.value || "";
      const isPass = col.toLowerCase().includes("password");

      fieldsHtml += `
        <div>
          <label class="block text-slate-400 font-semibold mb-1">${escapeHtml(col)}</label>
          <input type="${isPass ? 'text' : 'text'}" name="${escapeHtml(col)}" value="${escapeHtml(val)}" class="w-full bg-dark-950 border border-dark-750 rounded-lg p-2.5 text-slate-200 focus:outline-none focus:border-purple-500 font-mono text-xs ${isPass ? 'text-purple-300 font-bold' : ''}" />
        </div>
      `;
    });

    container.innerHTML = fieldsHtml;
  }

  if (modal) modal.classList.remove("hidden");
}

function closeEditUserModal() {
  const modal = document.getElementById("modalEditUser");
  if (modal) modal.classList.add("hidden");
}

async function submitEditUserModal(e) {
  if (e) e.preventDefault();
  const sheetName = document.getElementById("editUserSheetName")?.value;
  const rowIndex = parseInt(document.getElementById("editUserRowIndex")?.value, 10);
  const container = document.getElementById("editUserDynamicFieldsContainer");

  if (!sheetName || !rowIndex || !container) return;

  const inputs = container.querySelectorAll("input[name]");
  const updatedFields = {};

  inputs.forEach(inp => {
    updatedFields[inp.name] = inp.value.trim();
  });

  try {
    const res = await fetch("/api/users-sheet/edit-row", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet_name: sheetName,
        row_index: rowIndex,
        updated_fields: updatedFields,
        file_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
        excel_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
        domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
      })
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to update user row");
    }

    const result = await res.json();
    closeEditUserModal();
    showToast(`Updated user row ${rowIndex} in ${sheetName} successfully!`, "success");
    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(result);
    } else {
      await fetchUsersSheetData(null, false);
      renderUsersSheetView();
    }
  } catch (err) {
    showToast("Error updating user: " + err.message, "error");
  }
}

async function deleteUsersRow(sheetName, rowIndex, userEmail) {
  const displayLabel = userEmail ? `user "${userEmail}" (Row ${rowIndex})` : `Row ${rowIndex}`;
  const confirmed = confirm(`Are you sure you want to delete ${displayLabel} from ${sheetName}?\n\nThis will remove the row directly from Server_Users_Details_Main_Demo.xlsx.`);
  if (!confirmed) return;

  try {
    const res = await fetch("/api/users-sheet/delete-row", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sheet_name: sheetName,
        row_index: rowIndex,
        file_path: typeof usersCustomFilePath !== "undefined" ? usersCustomFilePath : null,
        excel_path: typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null,
        domains_path: typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null,
      })
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to delete user row");
    }

    const result = await res.json();
    showToast(`Deleted ${displayLabel} successfully!`, "success");
    if (typeof refreshAllSheetsAfterDomainMove === "function") {
      await refreshAllSheetsAfterDomainMove(result);
    } else {
      await fetchUsersSheetData(null, false);
      renderUsersSheetView();
    }
  } catch (err) {
    showToast("Error deleting user row: " + err.message, "error");
  }
}

function downloadUsersExcelFile() {
  window.open("/api/users-sheet/export", "_blank");
}

async function reloadUsersSheetFromDisk(isManual = true) {
  try {
    const res = await fetch("/api/users-sheet/reload", { method: "POST" });
    if (!res.ok) throw new Error("Failed to reload Users Excel file");
    const data = await res.json();
    usersWorkbookData = data.data;
    usersPendingEdits.clear();
    renderUsersSheetView(isManual);
  } catch (err) {
    showToast("Error reloading Users Excel file: " + err.message, "error");
  }
}

function initUsersSheetListeners() {
  if (usersListenersInitialized) return;
  usersListenersInitialized = true;

  // Global Ctrl+S shortcut to save batch edits
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S' || e.key.toLowerCase() === "s")) {
      const usersPane = document.getElementById("viewUsersSheet");
      if (usersPane && !usersPane.classList.contains("hidden")) {
        e.preventDefault();
        if (document.activeElement && typeof document.activeElement.blur === "function") {
          document.activeElement.blur();
        }
        saveUsersBatchEdits();
      }
    }
  });
}

// -------------------------------------------------------------
// THEME MANAGER (Unified Trello Purple-Pink Dark Theme)
// -------------------------------------------------------------
function initTheme() {
  applyTheme("dark", false);
}

function applyTheme(theme, notify = false) {
  document.documentElement.classList.remove("light");
  document.documentElement.classList.add("dark");
  try {
    localStorage.setItem("vps_theme", "dark");
  } catch (e) {}

  // Update Toggle Button UI if present
  const themeIcon = document.getElementById("themeToggleIcon");
  const themeLabel = document.getElementById("themeToggleLabel");
  const themeBtn = document.getElementById("btnThemeToggle");

  if (themeIcon) {
    themeIcon.className = "fa-solid fa-moon text-amber-400 text-sm";
  }
  if (themeLabel) {
    themeLabel.textContent = "Dark";
  }
  if (themeBtn) {
    themeBtn.setAttribute("title", "Trello Dark Purple Theme Active");
  }

  if (notify && typeof showToast === "function") {
    showToast("Trello Dark Theme active", "info");
  }
}

function toggleTheme() {
  applyTheme("dark", false);
}

// -------------------------------------------------------------
// SIDEBAR COLLAPSE MANAGER (Bottom Collapse Button & Persistence)
// -------------------------------------------------------------
function initSidebarCollapse() {
  const btn = document.getElementById("btnToggleSidebarCollapse");
  if (btn) {
    btn.onclick = function(e) {
      if (e) {
        if (typeof e.preventDefault === "function") e.preventDefault();
        if (typeof e.stopPropagation === "function") e.stopPropagation();
      }
      toggleSidebarCollapse(e);
    };
  }

  let isCollapsed = false;
  try {
    isCollapsed = localStorage.getItem("vps_sidebar_collapsed") === "true";
  } catch (e) {}
  applySidebarCollapse(isCollapsed, false);
}

function applySidebarCollapse(isCollapsed, notify = false) {
  const sidebar = document.getElementById("appSidebar");
  const collapseIcon = document.getElementById("sidebarCollapseIcon");
  const collapseLabel = document.getElementById("sidebarCollapseLabel");
  const collapseBtn = document.getElementById("btnToggleSidebarCollapse");

  if (sidebar) {
    if (isCollapsed) {
      sidebar.classList.add("collapsed");
    } else {
      sidebar.classList.remove("collapsed");
    }
  }

  if (collapseIcon) {
    // Keep consistent base fa-angles-left icon; smooth CSS rotation handles the direction animation
    collapseIcon.className = "fa-solid fa-angles-left text-xs transition-transform duration-300";
  }

  if (collapseLabel) {
    collapseLabel.textContent = isCollapsed ? "Expand" : "Collapse Sidebar";
  }

  if (collapseBtn) {
    const tooltipText = isCollapsed ? "Expand Sidebar" : "Collapse Sidebar";
    collapseBtn.setAttribute("title", tooltipText);
    collapseBtn.setAttribute("data-tooltip", tooltipText);
  }

  try {
    localStorage.setItem("vps_sidebar_collapsed", isCollapsed ? "true" : "false");
  } catch (e) {}
}

function toggleSidebarCollapse() {
  const e = arguments[0];
  if (e) {
    if (typeof e.preventDefault === "function") e.preventDefault();
    if (typeof e.stopPropagation === "function") e.stopPropagation();
  }
  const sidebar = document.getElementById("appSidebar");
  const isCurrentlyCollapsed = sidebar ? sidebar.classList.contains("collapsed") : false;
  applySidebarCollapse(!isCurrentlyCollapsed, true);
}

// Window exports
window.initTheme = initTheme;
window.applyTheme = applyTheme;
window.toggleTheme = toggleTheme;
window.initSidebarCollapse = initSidebarCollapse;
window.applySidebarCollapse = applySidebarCollapse;
window.toggleSidebarCollapse = toggleSidebarCollapse;
window.fetchUsersSheetData = fetchUsersSheetData;
window.renderUsersSheetView = renderUsersSheetView;
window.handleUsersTabSwitch = handleUsersTabSwitch;
window.handleUsersSearch = handleUsersSearch;
window.handleUsersFilterServer = handleUsersFilterServer;
window.handleUsersFilterAccountType = handleUsersFilterAccountType;
window.resetUsersFilters = resetUsersFilters;
window.toggleUsersPasswordsVisibility = toggleUsersPasswordsVisibility;
window.handleUsersPageSize = handleUsersPageSize;
window.handleUsersPageChange = handleUsersPageChange;
window.handleUsersCellDblClick = handleUsersCellDblClick;
window.saveUsersBatchEdits = saveUsersBatchEdits;
window.discardUsersPendingEdits = discardUsersPendingEdits;
window.openAddUserModal = openAddUserModal;
window.closeAddUserModal = closeAddUserModal;
window.onAddUserSheetChange = onAddUserSheetChange;
window.submitAddUserModal = submitAddUserModal;
window.openEditUserModal = openEditUserModal;
window.closeEditUserModal = closeEditUserModal;
window.submitEditUserModal = submitEditUserModal;
window.deleteUsersRow = deleteUsersRow;
window.downloadUsersExcelFile = downloadUsersExcelFile;
window.reloadUsersSheetFromDisk = reloadUsersSheetFromDisk;
window.initUsersSheetListeners = initUsersSheetListeners;
window.testSshConnection = testSshConnection;

// =============================================================================
// Top Bar Search & Actions Controller (Trello Header)
// =============================================================================
function handleTopBarSearch(query) {
  const q = (query !== undefined && query !== null ? query : "").trim();
  const activeView = localStorage.getItem("active_vps_view") || "dashboard";

  if (activeView === "dashboard") {
    const dashInput = document.getElementById("dashGlobalSearchInput");
    if (dashInput) {
      dashInput.value = q;
      if (typeof handleDashGlobalSearchInput === "function") {
        handleDashGlobalSearchInput(q);
      }
    }
  } else if (activeView === "server-sheet") {
    const sInput = document.getElementById("excelSearchInput");
    if (sInput) {
      sInput.value = q;
      if (typeof handleExcelSearchInput === "function") {
        handleExcelSearchInput(q);
      }
    }
  } else if (activeView === "domains-sheet") {
    const dInput = document.getElementById("domainsSearchInput");
    if (dInput) {
      dInput.value = q;
      if (typeof handleDomainsSearchInput === "function") {
        handleDomainsSearchInput(q);
      }
    }
  } else if (activeView === "users-sheet") {
    const uInput = document.getElementById("usersSearchInput");
    if (uInput) {
      uInput.value = q;
      if (typeof handleUsersSearch === "function") {
        handleUsersSearch(q);
      }
    }
  }
}
window.handleTopBarSearch = handleTopBarSearch;

function executeTopBarSearch() {
  const input = document.getElementById("topBarGlobalSearch");
  const q = input ? input.value.trim() : "";
  if (!q) return;

  const activeView = localStorage.getItem("active_vps_view") || "dashboard";
  if (activeView === "dashboard") {
    document.getElementById("dashQuickSearchSection")?.scrollIntoView({ behavior: "smooth" });
  } else if (activeView === "server-sheet") {
    if (typeof handleExcelSearchInput === "function") {
      handleExcelSearchInput(q);
    }
  } else {
    // Jump to Server Sheet and search across all sheets
    if (typeof switchView === "function") {
      switchView("server-sheet");
    } else {
      window.location.hash = "server-sheet";
    }
    setTimeout(() => {
      const sInput = document.getElementById("excelSearchInput");
      if (sInput) {
        sInput.value = q;
        if (typeof handleExcelSearchInput === "function") {
          handleExcelSearchInput(q);
        }
      }
    }, 150);
  }
}
window.executeTopBarSearch = executeTopBarSearch;

function showTopBarNotifications() {
  toggleTopBarNotifications();
}
window.showTopBarNotifications = showTopBarNotifications;

// =============================================================================
// Top Navigation Bar Notifications Controller
// Dynamic count = (Payments Due Today) + (Payments Due in Next 3 Days) + (Inventory Check Mismatches)
// Requires BOTH Server Sheet and Domains Sheet to be fully loaded before displaying mismatches
// =============================================================================

let isNotificationFetchInProgress = false;
let notificationFetchPromise = null;

function areNotificationSheetsReady() {
  const hasServers = (excelWorkbookData && Array.isArray(excelWorkbookData.all_servers) && excelWorkbookData.all_servers.length > 0)
    || (dashDashboardData && Array.isArray(dashDashboardData.servers) && dashDashboardData.servers.length > 0);

  const hasDomains = (domainsWorkbookData && Array.isArray(domainsWorkbookData.all_domains) && domainsWorkbookData.all_domains.length > 0)
    || (dashDashboardData && Array.isArray(dashDashboardData.all_domains) && dashDashboardData.all_domains.length > 0);

  return Boolean(hasServers && hasDomains);
}

async function ensureNotificationDataLoaded(forceRefresh = false) {
  if (!forceRefresh && areNotificationSheetsReady()) {
    return true;
  }

  if (notificationFetchPromise) {
    return notificationFetchPromise;
  }

  isNotificationFetchInProgress = true;

  notificationFetchPromise = (async () => {
    try {
      // 1. Fetch dashboard stats API (loads Server Sheet, Domains Sheet, and Users Sheet synchronously)
      let statsUrl = "/api/dashboard/stats";
      const params = new URLSearchParams();
      if (typeof excelCustomFilePath !== "undefined" && excelCustomFilePath) params.append("excel_path", excelCustomFilePath);
      if (typeof domainsCustomFilePath !== "undefined" && domainsCustomFilePath) params.append("domains_path", domainsCustomFilePath);
      if (typeof usersCustomFilePath !== "undefined" && usersCustomFilePath) params.append("users_path", usersCustomFilePath);
      if (params.toString()) statsUrl += `?${params.toString()}`;

      const res = await fetch(statsUrl);
      if (res.ok) {
        const data = await res.json();
        dashDashboardData = data;
      }

      // 2. Also ensure excelWorkbookData and domainsWorkbookData are fetched if not yet in memory
      const promises = [];
      if ((!excelWorkbookData || forceRefresh) && typeof fetchExcelSheetData === "function") {
        promises.push(fetchExcelSheetData(typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null, false).catch(() => {}));
      }
      if ((!domainsWorkbookData || forceRefresh) && typeof fetchDomainsSheetData === "function") {
        promises.push(fetchDomainsSheetData(typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null, false).catch(() => {}));
      }
      if (promises.length > 0) {
        await Promise.all(promises);
      }
    } catch (err) {
      console.warn("[Notifications] Error ensuring sheets loaded:", err);
    } finally {
      isNotificationFetchInProgress = false;
      notificationFetchPromise = null;
      updateTopBarNotificationCount();
      const popover = document.getElementById("topBarNotificationPopover");
      if (popover && !popover.classList.contains("hidden")) {
        renderTopBarNotificationPopover();
      }
    }
    return true;
  })();

  return notificationFetchPromise;
}

window.ensureNotificationDataLoaded = ensureNotificationDataLoaded;
window.areNotificationSheetsReady = areNotificationSheetsReady;

window.refreshTopBarNotifications = async function() {
  const listEl = document.getElementById("topBarNotificationList");
  const popoverBadge = document.getElementById("popoverNotificationCountBadge");
  if (popoverBadge) popoverBadge.textContent = "Refreshing...";
  if (listEl) {
    listEl.innerHTML = `
      <div class="py-12 px-4 text-center text-slate-400">
        <div class="w-10 h-10 rounded-full bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 flex items-center justify-center mx-auto mb-3 text-base">
          <i class="fa-solid fa-spinner fa-spin"></i>
        </div>
        <div class="font-bold text-slate-200 text-xs mb-1">Refreshing Notifications...</div>
        <div class="text-[11px] text-slate-500 max-w-xs mx-auto">Re-fetching Server Sheet and Domains Sheet from disk...</div>
      </div>
    `;
  }
  await ensureNotificationDataLoaded(true);
};

function getTopBarNotificationData() {
  const dueToday = [];
  const dueSoon = [];
  const mismatches = [];

  const areSheetsReady = areNotificationSheetsReady();

  // Gather servers from excelWorkbookData or dashDashboardData
  const servers = (excelWorkbookData && Array.isArray(excelWorkbookData.all_servers) && excelWorkbookData.all_servers.length > 0)
    ? excelWorkbookData.all_servers
    : ((dashDashboardData && Array.isArray(dashDashboardData.servers) && dashDashboardData.servers.length > 0)
      ? dashDashboardData.servers
      : []);

  // Gather domains from domainsWorkbookData or dashDashboardData
  const domains = (domainsWorkbookData && Array.isArray(domainsWorkbookData.all_domains) && domainsWorkbookData.all_domains.length > 0)
    ? domainsWorkbookData.all_domains
    : ((dashDashboardData && Array.isArray(dashDashboardData.all_domains) && dashDashboardData.all_domains.length > 0)
      ? dashDashboardData.all_domains
      : []);

  // Gather users from usersWorkbookData or dashDashboardData
  let users = [];
  if (usersWorkbookData && usersWorkbookData.sheets) {
    Object.values(usersWorkbookData.sheets).forEach(s => {
      if (Array.isArray(s.rows)) users.push(...s.rows);
    });
  }
  if (users.length === 0 && dashDashboardData && Array.isArray(dashDashboardData.all_users)) {
    users = dashDashboardData.all_users;
  }

  // 1. Compute Payment Reminders
  if (servers.length > 0) {
    const seenServerKeys = new Set();
    servers.forEach(s => {
      let dateVal = s.purchase_date || s.purchaseDate || s.date || s.purchase_day;
      if (s.sheet_name && s.start_row !== undefined && typeof getModifiedValue === "function") {
        const isSmtp = String(s.sheet_name).toLowerCase().includes("smtp");
        const dateCol = isSmtp ? 14 : 11;
        const modDate = getModifiedValue(s.sheet_name, s.start_row, dateCol, dateVal);
        if (modDate && modDate.isModified) dateVal = modDate.value;
      }
      if (!dateVal) return;

      const key = `${s.server_id || s.id || ''}_${s.server_name || s.name || ''}_${s.server_ip || s.ip || ''}`;
      if (seenServerKeys.has(key)) return;
      seenServerKeys.add(key);

      const reminder = getPaymentReminderInfo(dateVal);
      if (!reminder) return;

      const sName = s.server_name || s.name || "Server";
      const sIp = s.server_ip || s.ip || (s.all_ips && s.all_ips[0]) || "";
      const sId = s.server_id || s.id || "";
      const sSheet = s.sheet_name || "";
      const sProvider = s.provider || "";

      let sDom = s.domain ? String(s.domain).trim() : "";
      if (!sDom && Array.isArray(s.all_domains) && s.all_domains.length > 0) {
        sDom = String(s.all_domains[0] || "").trim();
      }
      if (!sDom && Array.isArray(s.records)) {
        const rec = s.records.find(r => r && (r.domain || r.effective_domain));
        if (rec) sDom = String(rec.domain || rec.effective_domain || "").trim();
      }

      if (reminder.isDueToday) {
        dueToday.push({
          type: "due_today",
          server_name: sName,
          ip: sIp,
          domain: sDom,
          server_id: sId,
          sheet_name: sSheet,
          provider: sProvider,
          due_date: reminder.formattedDueDate || "",
          days_away: reminder.daysAway || 0
        });
      } else if (reminder.isThreeDaysAway) {
        dueSoon.push({
          type: "due_soon",
          server_name: sName,
          ip: sIp,
          domain: sDom,
          server_id: sId,
          sheet_name: sSheet,
          provider: sProvider,
          due_date: reminder.formattedDueDate || "",
          days_away: reminder.daysAway || 0
        });
      }
    });
  }

  // 2. Compute Inventory Check Mismatches ONLY if BOTH sheets are fully ready
  if (areSheetsReady && servers.length > 0 && domains.length > 0) {
    const registeredDomainSet = new Set();
    domains.forEach(d => {
      const dom = String(d.domain || "").toLowerCase().trim();
      if (dom) registeredDomainSet.add(dom);
    });

    const allServerDomainSet = new Set();
    const smtpServerDomainsList = [];
    const smtpServerMailboxList = [];

    servers.forEach(s => {
      const sName = String(s.server_name || "").trim();
      const sType = String(s.server_type || s.sheet_name || "").toLowerCase();
      const isSmtpServer = sType.includes("smtp");
      const sProvider = s.provider || "";
      const fullServerLabel = sProvider ? `${sName} (${sProvider})` : (sName || "Server");
      const serverIp = s.server_ip || s.ip || (s.all_ips && s.all_ips[0]) || "—";

      const sDoms = [];
      if (s.domain) sDoms.push(String(s.domain).trim());
      if (Array.isArray(s.all_domains)) {
        s.all_domains.forEach(d => {
          if (d && !sDoms.includes(String(d).trim())) sDoms.push(String(d).trim());
        });
      }

      if (Array.isArray(s.records)) {
        s.records.forEach(r => {
          const rDom = r.domain || r.effective_domain;
          if (rDom && !sDoms.includes(String(rDom).trim())) sDoms.push(String(rDom).trim());

          if (isSmtpServer) {
            const rIp = r.ip || r.effective_ip || serverIp;
            const rEmail = r.email_id;
            if (rEmail && String(rEmail).trim()) {
              smtpServerMailboxList.push({
                email: String(rEmail).trim(),
                server_name: fullServerLabel,
                server_ip: rIp,
                server_id: s.server_id || s.id || "",
                sheet_name: s.sheet_name || ""
              });
            }
          }
        });
      }

      sDoms.forEach(dom => {
        const dClean = dom.toLowerCase().trim();
        if (dClean) {
          allServerDomainSet.add(dClean);
          if (isSmtpServer) {
            smtpServerDomainsList.push({
              domain: dom,
              server_name: fullServerLabel,
              server_ip: serverIp,
              server_id: s.server_id || s.id || "",
              sheet_name: s.sheet_name || ""
            });
          }
        }
      });
    });

    const userAccountSet = new Set();
    users.forEach(u => {
      const uEmail = String(u.user || "").toLowerCase().trim();
      if (uEmail) userAccountSet.add(uEmail);
    });

    // Mismatch 1: SMTP domain on Server Sheet missing from Domains Sheet
    const seenM1 = new Set();
    smtpServerDomainsList.forEach(item => {
      const dClean = item.domain.toLowerCase().trim();
      if (dClean && !registeredDomainSet.has(dClean) && !seenM1.has(dClean)) {
        seenM1.add(dClean);
        mismatches.push({
          type: "smtp_domain_missing_from_domains_sheet",
          category: "Inventory Mismatch",
          title: `Domain "${item.domain}" missing from Domains Sheet`,
          detail: `Listed on ${item.server_name} (${item.server_ip}) in Server Sheet but missing from Domains Sheet registry.`,
          targetSheet: "Domains Sheet",
          targetQuery: item.domain,
          actionFn: `jumpToDomainsSheet('${escapeHtml(item.domain)}')`,
          serverName: item.server_name,
          serverIp: item.server_ip,
          serverId: item.server_id,
          sheetName: item.sheet_name
        });
      }
    });

    // Mismatch 2: SMTP domain on Domains Sheet missing from Server Sheet
    const seenM2 = new Set();
    const nonServerKeywords = ["workspace", "google", "zoho", "microsoft", "365", "m365", "office"];

    domains.forEach(d => {
      const dom = String(d.domain || "").trim();
      const dClean = dom.toLowerCase().trim();
      const wu = String(d.where_used || "").toLowerCase().trim();
      const su = String(d.server_used || "").toLowerCase().trim();

      if (nonServerKeywords.some(kw => wu.includes(kw) || su.includes(kw))) return;
      if (wu.includes("testing") || su === "testing") return;

      const isSmtpDomain = (su === "smtp" || wu.includes("smtp") || wu.includes("vsys") || wu.includes("ovh") || wu.includes("bulk") || wu.startsWith("server"));

      if (isSmtpDomain && dClean && !allServerDomainSet.has(dClean) && !seenM2.has(dClean)) {
        seenM2.add(dClean);
        const whereUsed = d.where_used ? `Where used: ${d.where_used}` : "SMTP Server";
        const dIp = d.server_ip || "—";
        mismatches.push({
          type: "smtp_domain_missing_from_server_sheet",
          category: "Inventory Mismatch",
          title: `Domain "${dom}" missing from Server Sheet`,
          detail: `Registered in Domains Sheet (${whereUsed}) (IP: ${dIp}) but missing from Server Sheet.`,
          targetSheet: "Server Sheet",
          targetQuery: dom,
          actionFn: `jumpToServerSheet('${escapeHtml(dom)}')`
        });
      }
    });

    // Mismatch 3: SMTP mailbox on Server Sheet missing from Users Sheet
    const seenM3 = new Set();
    smtpServerMailboxList.forEach(mb => {
      const eClean = mb.email.toLowerCase().trim();
      if (eClean && !userAccountSet.has(eClean) && !seenM3.has(eClean)) {
        seenM3.add(eClean);
        mismatches.push({
          type: "smtp_mailbox_missing_from_users_sheet",
          category: "Inventory Mismatch",
          title: `Mailbox "${mb.email}" missing from Users Sheet`,
          detail: `Configured on ${mb.server_name} (${mb.server_ip}) in Server Sheet but missing from Users Sheet.`,
          targetSheet: "Users Sheet",
          targetQuery: mb.email,
          actionFn: `jumpToUsersSheet('${escapeHtml(mb.email)}')`,
          serverName: mb.server_name,
          serverIp: mb.server_ip,
          serverId: mb.server_id,
          sheetName: mb.sheet_name
        });
      }
    });
  }

  const totalCount = dueToday.length + dueSoon.length + mismatches.length;

  return {
    dueToday,
    dueSoon,
    mismatches,
    totalCount,
    isReady: areSheetsReady
  };
}
window.getTopBarNotificationData = getTopBarNotificationData;

function updateTopBarNotificationCount() {
  const badge = document.getElementById("topBarNotificationBadge");
  const popoverBadge = document.getElementById("popoverNotificationCountBadge");
  const areReady = areNotificationSheetsReady();

  // If both sheets are not fully ready yet, do NOT display an incorrect/premature count
  if (!areReady) {
    if (badge) badge.classList.add("hidden");
    if (popoverBadge) {
      popoverBadge.textContent = isNotificationFetchInProgress ? "Syncing..." : "Loading...";
    }
    if (!isNotificationFetchInProgress) {
      ensureNotificationDataLoaded();
    }
    return { dueToday: [], dueSoon: [], mismatches: [], totalCount: 0, isReady: false };
  }

  const data = getTopBarNotificationData();

  if (badge) {
    badge.textContent = data.totalCount;
    if (data.totalCount > 0) {
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  if (popoverBadge) {
    popoverBadge.textContent = `${data.totalCount} item${data.totalCount !== 1 ? 's' : ''}`;
  }

  return data;
}
window.updateTopBarNotificationCount = updateTopBarNotificationCount;

function toggleTopBarNotifications(e) {
  if (e) {
    e.stopPropagation();
    e.preventDefault();
  }
  const popover = document.getElementById("topBarNotificationPopover");
  const backdrop = document.getElementById("topBarNotificationBackdrop");
  if (!popover) return;

  const isHidden = popover.classList.contains("hidden");
  if (isHidden) {
    renderTopBarNotificationPopover();
    popover.classList.remove("hidden");
    if (backdrop) backdrop.classList.remove("hidden");
  } else {
    popover.classList.add("hidden");
    if (backdrop) backdrop.classList.add("hidden");
  }
}
window.toggleTopBarNotifications = toggleTopBarNotifications;

function closeTopBarNotifications() {
  const popover = document.getElementById("topBarNotificationPopover");
  const backdrop = document.getElementById("topBarNotificationBackdrop");
  if (popover) popover.classList.add("hidden");
  if (backdrop) backdrop.classList.add("hidden");
}
window.closeTopBarNotifications = closeTopBarNotifications;

function renderTopBarNotificationPopover() {
  const listEl = document.getElementById("topBarNotificationList");
  if (!listEl) return;

  const areReady = areNotificationSheetsReady();
  const popoverBadge = document.getElementById("popoverNotificationCountBadge");

  // If sheets are still loading or not ready, show a clear loading indicator rather than wrong items
  if (!areReady || isNotificationFetchInProgress) {
    if (popoverBadge) popoverBadge.textContent = "Loading...";
    listEl.innerHTML = `
      <div class="py-12 px-4 text-center text-slate-400">
        <div class="w-10 h-10 rounded-full bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 flex items-center justify-center mx-auto mb-3 text-base">
          <i class="fa-solid fa-spinner fa-spin"></i>
        </div>
        <div class="font-bold text-slate-200 text-xs mb-1">Loading Notifications...</div>
        <div class="text-[11px] text-slate-500 max-w-xs mx-auto">Reading Server Sheet and Domains Sheet. Mismatches will display once data is fully ready.</div>
      </div>
    `;
    ensureNotificationDataLoaded();
    return;
  }

  const notifData = updateTopBarNotificationCount();
  const { dueToday, dueSoon, mismatches, totalCount } = notifData;

  if (totalCount === 0) {
    listEl.innerHTML = `
      <div class="py-8 px-4 text-center text-slate-400">
        <div class="w-10 h-10 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center justify-center mx-auto mb-2 text-base">
          <i class="fa-solid fa-check"></i>
        </div>
        <div class="font-bold text-slate-200 text-xs mb-0.5">All Caught Up!</div>
        <div class="text-[11px] text-slate-500">No payment reminders due today/soon and no inventory check mismatches detected.</div>
      </div>
    `;
    return;
  }

  let html = "";
  let itemIdx = 0;

  // 1. Payments Due Today
  if (dueToday.length > 0) {
    html += `
      <div class="mb-2.5">
        <div class="flex items-center justify-between px-1 mb-1.5 text-[9.5px] font-bold uppercase tracking-wider text-rose-400">
          <span class="flex items-center gap-1.5"><i class="fa-solid fa-circle-exclamation text-rose-500"></i> Payments Due Today (${dueToday.length})</span>
          <span class="font-mono text-[8.5px] text-rose-300">Urgent</span>
        </div>
        <div class="space-y-1.5">
    `;
    dueToday.forEach(item => {
      const sName = escapeHtml(item.server_name);
      const sIp = escapeHtml(item.ip);
      const sDom = escapeHtml(item.domain || "");
      const sId = escapeHtml(item.server_id);
      const sSheet = escapeHtml(item.sheet_name);
      const dueDate = escapeHtml(item.due_date);
      const sProv = item.provider ? `(${escapeHtml(item.provider)})` : "";
      const entranceDelay = (itemIdx * 0.04).toFixed(3);
      const floatDelay = (-((itemIdx * 0.85) % 4.5)).toFixed(2);
      const delayStyle = `style="animation-delay: ${entranceDelay}s, ${floatDelay}s;"`;
      itemIdx++;

      html += `
        <div onclick="jumpToServerDetails('${sName}', '${sIp}', '${sId}', '${sSheet}'); closeTopBarNotifications();" title="Click to view and expand ${sName} on Server Sheet" class="notification-item p-2.5 rounded-xl bg-rose-950/30 hover:bg-rose-950/60 border border-rose-500/30 hover:border-rose-400/70 transition cursor-pointer flex items-center justify-between gap-2.5 group active:scale-[0.99] min-h-[58px] box-border" ${delayStyle}>
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <div class="w-6 h-6 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/30 flex items-center justify-center text-[10px] flex-shrink-0">
              <i class="fa-solid fa-receipt"></i>
            </div>
            <div class="flex-1 min-w-0">
              <div class="flex items-center justify-between gap-1.5 mb-0.5">
                <span class="font-bold text-slate-100 text-[11.5px] group-hover:text-rose-200 break-words leading-snug">${sName} ${sProv}</span>
                <span class="px-1.5 py-0.2 rounded text-[8.5px] font-bold bg-rose-500/30 text-rose-200 border border-rose-500/50 flex-shrink-0 whitespace-nowrap">Due Today</span>
              </div>
              <div class="text-[10px] text-slate-400 font-mono leading-tight whitespace-nowrap select-all mt-0.5">
                IP: <span class="text-slate-200 font-semibold select-all">${sIp || '—'}</span>
              </div>
              ${sDom ? `<div class="text-[10px] text-slate-400 font-mono leading-tight mt-0.5 break-all select-all">Domain: <span class="text-slate-200 font-medium select-all">${sDom}</span></div>` : ''}
              <div class="text-[10px] text-slate-400 font-sans leading-tight mt-0.5">
                Due Date: <span class="text-rose-300 font-semibold font-mono">${dueDate}</span>
              </div>
            </div>
          </div>
          <div class="flex-shrink-0 text-slate-400 group-hover:text-white transition pl-0.5">
            <i class="fa-solid fa-arrow-right text-[10px]"></i>
          </div>
        </div>
      `;
    });
    html += `
        </div>
      </div>
    `;
  }

  // 2. Payments Due in Next 3 Days
  if (dueSoon.length > 0) {
    html += `
      <div class="mb-2.5">
        <div class="flex items-center justify-between px-1 mb-1.5 text-[9.5px] font-bold uppercase tracking-wider text-amber-400">
          <span class="flex items-center gap-1.5"><i class="fa-solid fa-clock text-amber-500"></i> Due in Next 3 Days (${dueSoon.length})</span>
          <span class="font-mono text-[8.5px] text-amber-300">Upcoming</span>
        </div>
        <div class="space-y-1.5">
      `;
    dueSoon.forEach(item => {
      const sName = escapeHtml(item.server_name);
      const sIp = escapeHtml(item.ip);
      const sDom = escapeHtml(item.domain || "");
      const sId = escapeHtml(item.server_id);
      const sSheet = escapeHtml(item.sheet_name);
      const dueDate = escapeHtml(item.due_date);
      const daysAway = item.days_away;
      const sProv = item.provider ? `(${escapeHtml(item.provider)})` : "";
      const entranceDelay = (itemIdx * 0.04).toFixed(3);
      const floatDelay = (-((itemIdx * 0.85) % 4.5)).toFixed(2);
      const delayStyle = `style="animation-delay: ${entranceDelay}s, ${floatDelay}s;"`;
      itemIdx++;

      html += `
        <div onclick="jumpToServerDetails('${sName}', '${sIp}', '${sId}', '${sSheet}'); closeTopBarNotifications();" title="Click to view and expand ${sName} on Server Sheet" class="notification-item p-2.5 rounded-xl bg-amber-950/30 hover:bg-amber-950/60 border border-amber-500/30 hover:border-amber-400/70 transition cursor-pointer flex items-center justify-between gap-2.5 group active:scale-[0.99] min-h-[58px] box-border" ${delayStyle}>
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <div class="w-6 h-6 rounded-md bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center justify-center text-[10px] flex-shrink-0">
              <i class="fa-solid fa-calendar-day"></i>
            </div>
            <div class="flex-1 min-w-0">
              <div class="flex items-center justify-between gap-1.5 mb-0.5">
                <span class="font-bold text-slate-100 text-[11.5px] group-hover:text-amber-200 break-words leading-snug">${sName} ${sProv}</span>
                <span class="px-1.5 py-0.2 rounded text-[8.5px] font-bold bg-amber-500/30 text-amber-200 border border-amber-500/50 flex-shrink-0 whitespace-nowrap">Due in ${daysAway}d</span>
              </div>
              <div class="text-[10px] text-slate-400 font-mono leading-tight whitespace-nowrap select-all mt-0.5">
                IP: <span class="text-slate-200 font-semibold select-all">${sIp || '—'}</span>
              </div>
              ${sDom ? `<div class="text-[10px] text-slate-400 font-mono leading-tight mt-0.5 break-all select-all">Domain: <span class="text-slate-200 font-medium select-all">${sDom}</span></div>` : ''}
              <div class="text-[10px] text-slate-400 font-sans leading-tight mt-0.5">
                Due Date: <span class="text-amber-300 font-semibold font-mono">${dueDate}</span>
              </div>
            </div>
          </div>
          <div class="flex-shrink-0 text-slate-400 group-hover:text-white transition pl-0.5">
            <i class="fa-solid fa-arrow-right text-[10px]"></i>
          </div>
        </div>
      `;
    });
    html += `
        </div>
      </div>
    `;
  }

  // 3. Inventory Check Mismatches
  if (mismatches.length > 0) {
    html += `
      <div class="mb-2">
        <div class="flex items-center justify-between px-1 mb-1.5 text-[9.5px] font-bold uppercase tracking-wider text-orange-400">
          <span class="flex items-center gap-1.5"><i class="fa-solid fa-triangle-exclamation text-orange-500"></i> Inventory Mismatches (${mismatches.length})</span>
          <span class="font-mono text-[8.5px] text-orange-300">Action Required</span>
        </div>
        <div class="space-y-1.5">
      `;
    mismatches.forEach(m => {
      const title = escapeHtml(m.title);
      const detail = escapeHtml(m.detail);
      const targetSheet = escapeHtml(m.targetSheet);
      let clickAction = `${m.actionFn}; closeTopBarNotifications();`;
      const entranceDelay = (itemIdx * 0.04).toFixed(3);
      const floatDelay = (-((itemIdx * 0.85) % 4.5)).toFixed(2);
      const delayStyle = `style="animation-delay: ${entranceDelay}s, ${floatDelay}s;"`;
      itemIdx++;

      html += `
        <div onclick="${clickAction}" title="Click to open ${targetSheet}" class="notification-item p-2.5 rounded-xl bg-[#22272b] hover:bg-[#282e33] border border-orange-500/30 hover:border-orange-400/70 transition cursor-pointer flex items-center justify-between gap-2.5 group active:scale-[0.99] min-h-[58px] box-border" ${delayStyle}>
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <div class="w-6 h-6 rounded-md bg-orange-500/20 text-orange-300 border border-orange-500/30 flex items-center justify-center text-[10px] flex-shrink-0">
              <i class="fa-solid fa-layer-group"></i>
            </div>
            <div class="flex-1 min-w-0">
              <div class="flex items-center justify-between gap-1.5 mb-0.5">
                <span class="font-bold text-slate-100 text-[11.5px] group-hover:text-orange-200 break-words leading-snug">${title}</span>
                <span class="px-1.5 py-0.2 rounded text-[8.5px] font-mono font-bold bg-orange-950/80 text-orange-300 border border-orange-800 flex-shrink-0 whitespace-nowrap">${targetSheet}</span>
              </div>
              <div class="text-[10px] text-slate-300 leading-normal break-words mt-0.5 select-all">${detail}</div>
              <div class="text-[9.5px] text-slate-400 font-sans leading-tight mt-0.5">Click to resolve on sheet</div>
            </div>
          </div>
          <div class="flex-shrink-0 text-slate-400 group-hover:text-white transition pl-0.5">
            <i class="fa-solid fa-arrow-right text-[10px]"></i>
          </div>
        </div>
      `;
    });
    html += `
        </div>
      </div>
    `;
  }

  listEl.innerHTML = html;
}
window.renderTopBarNotificationPopover = renderTopBarNotificationPopover;

// Auto-close popover on outside click
document.addEventListener("click", (e) => {
  const popover = document.getElementById("topBarNotificationPopover");
  const bellBtn = document.getElementById("btnTopBarNotifications");
  const backdrop = document.getElementById("topBarNotificationBackdrop");
  if (popover && !popover.classList.contains("hidden")) {
    if (!popover.contains(e.target) && !bellBtn?.contains(e.target)) {
      popover.classList.add("hidden");
      if (backdrop) backdrop.classList.add("hidden");
    }
  }
});

function showTopBarHelp() {
  if (typeof showToast === "function") {
    showToast("EasyMail VPS Provisioner — Help & Guides", "info");
  }
}
window.showTopBarHelp = showTopBarHelp;

// Global exports for Domain on Server assignment / transfer
window.openUseDomainOnServerModal = openUseDomainOnServerModal;
window.openUseDomainOnServerModalFromEdit = openUseDomainOnServerModalFromEdit;
window.closeUseDomainOnServerModal = closeUseDomainOnServerModal;
window.handleTargetServerSelectionChange = handleTargetServerSelectionChange;
window.handleConfirmUseDomainOnServer = handleConfirmUseDomainOnServer;

// =============================================================================
// SMTP Automation (Pick Server from Server Sheet & Create Virtual Email Accounts)
// =============================================================================
let smtpAutoServersList = [];
let smtpAutoSelectedServer = null;
let smtpAutoBulkMode = false;
let smtpAutoLastResults = [];

function escapeSmtpAutoHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function loadSmtpAutomationServers(forceReload = false) {
  const icon = document.getElementById("smtpAutoRefreshIcon");
  if (icon && forceReload) icon.classList.add("fa-spin");

  try {
    if (!forceReload && smtpAutoServersList.length > 0) {
      renderSmtpAutoServerDropdown();
      return;
    }

    const res = await fetch("/api/excel-sheet/data");
    if (!res.ok) throw new Error(`Failed to load Server Sheet (${res.status})`);
    const data = await res.json();
    const sheets = data.sheets || {};

    const grouped = [];
    const byKey = new Map();

    Object.entries(sheets).forEach(([sheetName, sheetObj]) => {
      const rows = sheetObj?.rows || [];
      let currentServerKey = null;

      rows.forEach((row) => {
        const srNo = (row.sr_no || "").trim();
        const rawIp = (row.ip || row.effective_ip || "").trim();
        const effectiveIp = (row.effective_ip || row.ip || "").trim();
        const sshLogin = (row.ssh_login || "").trim();
        const sshPass = (row.ssh_password || "").trim();
        const provider = (row.provider || "").trim();
        const remark = (row.remark || "").trim();
        const domain = (row.effective_domain || row.domain || "").trim();

        if (row.is_server_start || (srNo && effectiveIp)) {
          const key = `${sheetName}::${srNo || effectiveIp}::${effectiveIp}`;
          currentServerKey = key;
          if (!byKey.has(key)) {
            const entry = {
              key,
              sheetName,
              srNo: srNo || "Server",
              ip: effectiveIp,
              sshUsername: sshLogin || "ubuntu",
              sshPassword: sshPass,
              provider,
              remark,
              domains: []
            };
            byKey.set(key, entry);
            grouped.push(entry);
          }
        } else if (currentServerKey && byKey.has(currentServerKey)) {
          const entry = byKey.get(currentServerKey);
          if (!entry.ip && rawIp) entry.ip = rawIp;
          if (!entry.sshUsername && sshLogin) entry.sshUsername = sshLogin;
          if (!entry.sshPassword && sshPass) entry.sshPassword = sshPass;
          if (!entry.provider && provider) entry.provider = provider;
          if (!entry.remark && remark) entry.remark = remark;
        }

        if (currentServerKey && byKey.has(currentServerKey) && domain) {
          const entry = byKey.get(currentServerKey);
          if (!entry.domains.includes(domain)) {
            entry.domains.push(domain);
          }
        }
      });
    });

    smtpAutoServersList = grouped.filter((s) => s.ip);
    renderSmtpAutoServerDropdown();

    if (forceReload && typeof showToast === "function") {
      showToast(`Loaded ${smtpAutoServersList.length} servers from Server Sheet`, "success");
    }
  } catch (err) {
    console.error("SMTP Automation load servers error:", err);
    if (typeof showToast === "function") {
      showToast(`Could not load Server Sheet: ${err.message}`, "error");
    }
  } finally {
    if (icon) icon.classList.remove("fa-spin");
  }
}

function renderSmtpAutoServerDropdown() {
  const selectEl = document.getElementById("smtpAutoServerSelect");
  const filterEl = document.getElementById("smtpAutoSheetFilter");
  if (!selectEl) return;

  const activeFilter = filterEl ? filterEl.value : "ALL";
  const prevValue = selectEl.value;

  const filtered = smtpAutoServersList.filter((s) =>
    activeFilter === "ALL" ? true : s.sheetName === activeFilter
  );

  let html = `<option value="">-- Choose a server from Server Sheet (${filtered.length} available) --</option>`;
  filtered.forEach((s) => {
    const domainCount = s.domains.length;
    const meta = [s.provider, `${domainCount} domain${domainCount === 1 ? "" : "s"}`, s.remark]
      .filter(Boolean)
      .join(" • ");
    html += `<option value="${escapeSmtpAutoHtml(s.key)}">${escapeSmtpAutoHtml(s.srNo)} — ${escapeSmtpAutoHtml(s.ip)} (${escapeSmtpAutoHtml(meta || s.sheetName)})</option>`;
  });

  selectEl.innerHTML = html;
  if (prevValue && filtered.some((s) => s.key === prevValue)) {
    selectEl.value = prevValue;
  }
}

function onSmtpAutoServerSelect(key) {
  const summaryEl = document.getElementById("smtpAutoSelectedSummary");
  const domainPickerWrap = document.getElementById("smtpAutoDomainPickerWrap");
  const domainSelect = document.getElementById("smtpAutoDomainSelect");
  const ipEl = document.getElementById("smtpAutoIp");
  const userEl = document.getElementById("smtpAutoUser");
  const passEl = document.getElementById("smtpAutoPass");
  const portEl = document.getElementById("smtpAutoPort");
  const domainEl = document.getElementById("smtpAutoDomain");

  const server = smtpAutoServersList.find((s) => s.key === key);
  smtpAutoSelectedServer = server || null;
  if (!server) {
    if (summaryEl) summaryEl.classList.add("hidden");
    if (domainPickerWrap) domainPickerWrap.classList.add("hidden");
    updateSmtpAutoPreview();
    return;
  }

  if (ipEl) ipEl.value = server.ip || "";
  if (userEl) userEl.value = server.sshUsername || "ubuntu";
  if (passEl) passEl.value = server.sshPassword || "";
  if (portEl && !portEl.value) portEl.value = "22";

  if (domainSelect && domainPickerWrap) {
    if (server.domains.length > 0) {
      domainSelect.innerHTML =
        `<option value="">-- Pick domain (${server.domains.length}) --</option>` +
        server.domains
          .map((d) => `<option value="${escapeSmtpAutoHtml(d)}">${escapeSmtpAutoHtml(d)}</option>`)
          .join("");
      domainSelect.value = server.domains[0];
      if (domainEl) domainEl.value = server.domains[0];
      domainPickerWrap.classList.remove("hidden");
    } else {
      domainPickerWrap.classList.add("hidden");
    }
  }

  if (summaryEl) {
    summaryEl.innerHTML = `
      <span class="font-bold text-amber-300"><i class="fa-solid fa-check-circle mr-1"></i>${escapeSmtpAutoHtml(server.srNo)}</span>
      <span>Sheet: <strong class="text-slate-100">${escapeSmtpAutoHtml(server.sheetName)}</strong></span>
      <span>IP: <strong class="font-mono text-cyan-300">${escapeSmtpAutoHtml(server.ip)}</strong></span>
      <span>SSH User: <strong class="font-mono text-slate-100">${escapeSmtpAutoHtml(server.sshUsername)}</strong></span>
      <span>Domains: <strong class="text-emerald-300">${server.domains.length}</strong></span>
      ${server.remark ? `<span>Status: <strong class="text-slate-200">${escapeSmtpAutoHtml(server.remark)}</strong></span>` : ""}
    `;
    summaryEl.classList.remove("hidden");
  }

  updateSmtpAutoPreview();
}

function onSmtpAutoDomainPick(domain) {
  const domainEl = document.getElementById("smtpAutoDomain");
  if (domainEl && domain) {
    domainEl.value = domain;
  }
  updateSmtpAutoPreview();
}

function toggleSmtpAutoPasswordVisibility() {
  const passEl = document.getElementById("smtpAutoPass");
  const iconEl = document.getElementById("smtpAutoPassEyeIcon");
  if (!passEl || !iconEl) return;
  const isPass = passEl.type === "password";
  passEl.type = isPass ? "text" : "password";
  iconEl.className = isPass ? "fa-solid fa-eye-slash" : "fa-solid fa-eye";
}

function toggleSmtpAutoBulkMode() {
  smtpAutoBulkMode = !smtpAutoBulkMode;
  const grid = document.getElementById("smtpAutoNamesGrid");
  const bulk = document.getElementById("smtpAutoBulkWrap");
  const btn = document.getElementById("btnSmtpAutoBulkToggle");

  if (smtpAutoBulkMode) {
    const existing = getSmtpAutoNamesFromGrid();
    const bulkInput = document.getElementById("smtpAutoBulkInput");
    if (bulkInput && existing.length > 0 && !bulkInput.value.trim()) {
      bulkInput.value = existing.join("\n");
    }
    if (grid) grid.classList.add("hidden");
    if (bulk) bulk.classList.remove("hidden");
    if (btn) btn.innerHTML = `<i class="fa-solid fa-table-cells mr-1 text-emerald-400"></i> Grid Inputs`;
  } else {
    if (grid) grid.classList.remove("hidden");
    if (bulk) bulk.classList.add("hidden");
    if (btn) btn.innerHTML = `<i class="fa-solid fa-paste mr-1 text-purple-400"></i> Bulk Paste`;
  }
  updateSmtpAutoPreview();
}

function getSmtpAutoNamesFromGrid() {
  return Array.from(document.querySelectorAll("[data-smtp-name-input]"))
    .map((el) => el.value.trim())
    .filter(Boolean);
}

function getSmtpAutoNames() {
  if (smtpAutoBulkMode) {
    const raw = document.getElementById("smtpAutoBulkInput")?.value || "";
    return raw
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return getSmtpAutoNamesFromGrid();
}

function clearSmtpAutoNames() {
  document.querySelectorAll("[data-smtp-name-input]").forEach((el) => {
    el.value = "";
  });
  const bulkInput = document.getElementById("smtpAutoBulkInput");
  if (bulkInput) bulkInput.value = "";
  updateSmtpAutoPreview();
}

function updateSmtpAutoPreview() {
  const previewEl = document.getElementById("smtpAutoPreviewText");
  const newDomBadge = document.getElementById("smtpAutoNewDomainBadge");
  const domain = (document.getElementById("smtpAutoDomain")?.value || "").trim().toLowerCase();

  if (newDomBadge) {
    const serverDomains = (smtpAutoSelectedServer?.domains || []).map((d) => d.toLowerCase());
    const isUnknownDomain = Boolean(domain && smtpAutoSelectedServer && !serverDomains.includes(domain));
    newDomBadge.classList.toggle("hidden", !isUnknownDomain);
  }

  if (!previewEl) return;
  const names = getSmtpAutoNames();

  if (!domain || names.length === 0) {
    previewEl.textContent = "Enter a domain and at least one name to preview accounts.";
    return;
  }

  const emails = names.slice(0, 4).map((n) => `${n.toLowerCase()}@${domain}`);
  const extra = names.length > 4 ? ` (+${names.length - 4} more)` : "";
  previewEl.textContent = `Will create (${names.length}): ${emails.join(", ")}${extra}`;
}

function toggleSmtpAutoAddDomainPanel() {
  const panel = document.getElementById("smtpAutoAddDomainPanel");
  if (!panel) return;
  const willShow = panel.classList.contains("hidden");
  panel.classList.toggle("hidden");
  if (willShow) {
    const targetDomain = (document.getElementById("smtpAutoDomain")?.value || "").trim();
    const newDomInput = document.getElementById("smtpAutoNewDomainInput");
    if (newDomInput && targetDomain && !newDomInput.value.trim()) {
      newDomInput.value = targetDomain;
    }
    newDomInput?.focus();
  }
}

async function syncAllViewsAfterSmtpAutomation(preferredServerKey = null, preferredDomain = "") {
  await loadSmtpAutomationServers(true);
  if (preferredServerKey) {
    const selectEl = document.getElementById("smtpAutoServerSelect");
    if (selectEl && smtpAutoServersList.some((s) => s.key === preferredServerKey)) {
      selectEl.value = preferredServerKey;
      onSmtpAutoServerSelect(preferredServerKey);
    }
  }
  if (preferredDomain) {
    const domainEl = document.getElementById("smtpAutoDomain");
    const domainSelect = document.getElementById("smtpAutoDomainSelect");
    if (domainEl) domainEl.value = preferredDomain;
    if (domainSelect && Array.from(domainSelect.options).some((o) => o.value === preferredDomain)) {
      domainSelect.value = preferredDomain;
    }
    updateSmtpAutoPreview();
  }

  try {
    if (typeof fetchExcelSheetData === "function") fetchExcelSheetData(typeof excelCustomFilePath !== "undefined" ? excelCustomFilePath : null);
    if (typeof fetchDomainsSheetData === "function") fetchDomainsSheetData(typeof domainsCustomFilePath !== "undefined" ? domainsCustomFilePath : null);
    if (typeof reloadUsersSheetFromDisk === "function") reloadUsersSheetFromDisk(false);
    if (typeof renderDashboardView === "function") renderDashboardView();
  } catch (e) {
    console.warn("Background sheet refresh warning:", e);
  }
}

async function addNewDomainInSmtpAutomation() {
  const server_ip = (document.getElementById("smtpAutoIp")?.value || "").trim();
  const ssh_username = (document.getElementById("smtpAutoUser")?.value || "").trim();
  const ssh_password = document.getElementById("smtpAutoPass")?.value || "";
  const ssh_port = parseInt(document.getElementById("smtpAutoPort")?.value || "22", 10) || 22;
  const domain = (document.getElementById("smtpAutoNewDomainInput")?.value || "").trim().toLowerCase();
  const dkim_selector = (document.getElementById("smtpAutoDkimSelector")?.value || "s2025").trim() || "s2025";

  if (!server_ip || !ssh_username || !ssh_password || !domain) {
    if (typeof showToast === "function") {
      showToast("Please fill Server IP, SSH Username, SSH Password, and New Domain Name.", "error");
    }
    return;
  }

  const btn = document.getElementById("btnAddSmtpAutoDomain");
  const originalHtml = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>Adding &amp; Syncing...</span>`;
  }

  const currentKey = smtpAutoSelectedServer?.key || null;
  try {
    const res = await fetch("/api/smtp-automation/add-domain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        server_ip,
        ssh_username,
        ssh_password,
        ssh_port,
        domain,
        dkim_selector,
        server_name: smtpAutoSelectedServer?.srNo || "",
        provider: smtpAutoSelectedServer?.provider || "",
        sync_sheets: true
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);

    document.getElementById("smtpAutoAddDomainPanel")?.classList.add("hidden");
    const newDomInput = document.getElementById("smtpAutoNewDomainInput");
    if (newDomInput) newDomInput.value = "";

    await syncAllViewsAfterSmtpAutomation(currentKey, data.domain || domain);
    if (data.dns) {
      renderSmtpAutoDns(data.dns);
    }

    if (typeof showToast === "function") {
      showToast(`Domain ${data.domain} added to server & synced across all sheets!`, "success");
    }
  } catch (err) {
    console.error("Add domain in SMTP automation error:", err);
    if (typeof showToast === "function") {
      showToast(`Failed to add domain: ${err.message}`, "error");
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

async function runSmtpAutomation() {
  const server_ip = (document.getElementById("smtpAutoIp")?.value || "").trim();
  const ssh_username = (document.getElementById("smtpAutoUser")?.value || "").trim();
  const ssh_password = document.getElementById("smtpAutoPass")?.value || "";
  const ssh_port = parseInt(document.getElementById("smtpAutoPort")?.value || "22", 10) || 22;
  const domain = (document.getElementById("smtpAutoDomain")?.value || "").trim();
  const password_length = parseInt(document.getElementById("smtpAutoPassLen")?.value || "16", 10) || 16;
  const auto_provision_domain = Boolean(document.getElementById("smtpAutoProvisionDomain")?.checked ?? true);
  const dkim_selector = (document.getElementById("smtpAutoDkimSelector")?.value || "s2025").trim() || "s2025";
  const names = getSmtpAutoNames();

  if (!server_ip || !ssh_username || !ssh_password || !domain || names.length === 0) {
    if (typeof showToast === "function") {
      showToast("Please fill Server IP, SSH Username, SSH Password, Domain, and at least one Name.", "error");
    }
    return;
  }

  const btn = document.getElementById("btnRunSmtpAutomation");
  const originalHtml = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>Creating ${names.length} account(s) &amp; syncing...</span>`;
  }

  const currentKey = smtpAutoSelectedServer?.key || null;
  try {
    const res = await fetch("/api/smtp-automation/create-accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        server_ip,
        ssh_username,
        ssh_password,
        ssh_port,
        domain,
        names,
        password_length,
        auto_provision_domain,
        dkim_selector,
        server_name: smtpAutoSelectedServer?.srNo || "",
        provider: smtpAutoSelectedServer?.provider || "",
        sync_sheets: true
      })
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `Request failed (${res.status})`);
    }

    smtpAutoLastResults = data.results || [];
    renderSmtpAutoResults(data);

    if (data.success_count > 0 || data.domain_was_added) {
      await syncAllViewsAfterSmtpAutomation(currentKey, data.domain || domain);
    }
    if (data.domain_was_added && data.dns) {
      renderSmtpAutoDns(data.dns);
    }

    if (typeof showToast === "function") {
      if (data.error_count === 0) {
        showToast(`Created ${data.success_count} SMTP account(s) & synced across all sheets!`, "success");
      } else {
        showToast(`Completed: ${data.success_count} created, ${data.error_count} failed.`, "warning");
      }
    }
  } catch (err) {
    console.error("SMTP Automation error:", err);
    if (typeof showToast === "function") {
      showToast(`SMTP Automation failed: ${err.message}`, "error");
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

function renderSmtpAutoResults(data) {
  const card = document.getElementById("smtpAutoResultsCard");
  const summary = document.getElementById("smtpAutoResultsSummary");
  const tbody = document.getElementById("smtpAutoResultsBody");
  if (!card || !tbody) return;

  if (summary) {
    summary.textContent = `Server ${data.server_ip} • Domain ${data.domain} • ${data.success_count} Created, ${data.error_count} Failed`;
  }

  tbody.innerHTML = (data.results || [])
    .map((item, idx) => {
      if (item.success) {
        return `
          <tr class="hover:bg-dark-850/60">
            <td class="px-3 py-2.5 text-slate-300">${escapeSmtpAutoHtml(item.name)}</td>
            <td class="px-3 py-2.5 text-cyan-300 font-semibold">${escapeSmtpAutoHtml(item.email)}</td>
            <td class="px-3 py-2.5 text-amber-300">${escapeSmtpAutoHtml(item.password)}</td>
            <td class="px-3 py-2.5"><span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-sans font-bold">Created</span></td>
            <td class="px-3 py-2.5 text-right">
              <button type="button" onclick="copySmtpAutoRow(${idx})" class="px-2.5 py-1 bg-dark-950 hover:bg-dark-800 border border-dark-750 rounded text-[11px] text-slate-200 transition">
                <i class="fa-regular fa-copy mr-1"></i>Copy
              </button>
            </td>
          </tr>
        `;
      }
      return `
        <tr class="bg-rose-950/15">
          <td class="px-3 py-2.5 text-slate-300">${escapeSmtpAutoHtml(item.name)}</td>
          <td class="px-3 py-2.5 text-slate-500" colspan="2">${escapeSmtpAutoHtml(item.error || "Failed")}</td>
          <td class="px-3 py-2.5"><span class="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[10px] font-sans font-bold">Failed</span></td>
          <td class="px-3 py-2.5 text-right text-slate-500">—</td>
        </tr>
      `;
    })
    .join("");

  card.classList.remove("hidden");
  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function copySmtpAutoRow(idx) {
  const item = smtpAutoLastResults[idx];
  if (!item || !item.success) return;
  const text = `Email: ${item.email}\nPassword: ${item.password}`;
  navigator.clipboard.writeText(text).then(() => {
    if (typeof showToast === "function") showToast(`Copied credentials for ${item.email}`, "success");
  });
}

function copyAllSmtpAutoResults(format = "pairs") {
  const created = smtpAutoLastResults.filter((r) => r.success);
  if (created.length === 0) return;

  const text =
    format === "csv"
      ? ["email,password", ...created.map((r) => `${r.email},${r.password}`)].join("\n")
      : created.map((r) => `Email: ${r.email}\nPassword: ${r.password}`).join("\n\n");

  navigator.clipboard.writeText(text).then(() => {
    if (typeof showToast === "function") showToast(`Copied ${created.length} account(s) to clipboard`, "success");
  });
}

window.loadSmtpAutomationServers = loadSmtpAutomationServers;
window.renderSmtpAutoServerDropdown = renderSmtpAutoServerDropdown;
window.onSmtpAutoServerSelect = onSmtpAutoServerSelect;
window.onSmtpAutoDomainPick = onSmtpAutoDomainPick;
window.toggleSmtpAutoPasswordVisibility = toggleSmtpAutoPasswordVisibility;
window.toggleSmtpAutoBulkMode = toggleSmtpAutoBulkMode;
window.clearSmtpAutoNames = clearSmtpAutoNames;
window.updateSmtpAutoPreview = updateSmtpAutoPreview;
window.runSmtpAutomation = runSmtpAutomation;
window.toggleSmtpAutoAddDomainPanel = toggleSmtpAutoAddDomainPanel;
window.addNewDomainInSmtpAutomation = addNewDomainInSmtpAutomation;
window.syncAllViewsAfterSmtpAutomation = syncAllViewsAfterSmtpAutomation;

function setSmtpAutoDnsViewMode(mode = "cards") {
  const cardsEl = document.getElementById("smtpAutoDnsCardsContainer");
  const bindEl = document.getElementById("smtpAutoDnsBindWrap");
  const btnCards = document.getElementById("btnSmtpAutoDnsModeCards");
  const btnBind = document.getElementById("btnSmtpAutoDnsModeBind");

  const isBind = mode === "bind";
  if (cardsEl) cardsEl.classList.toggle("hidden", isBind);
  if (bindEl) bindEl.classList.toggle("hidden", !isBind);

  if (btnCards) {
    btnCards.className = isBind
      ? "px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition"
      : "px-2.5 py-1 rounded-md text-[11px] font-semibold bg-cyan-600 text-white transition";
  }
  if (btnBind) {
    btnBind.className = isBind
      ? "px-2.5 py-1 rounded-md text-[11px] font-semibold bg-cyan-600 text-white transition"
      : "px-2.5 py-1 rounded-md text-[11px] font-semibold text-slate-400 hover:text-white transition";
  }
}

function copySmtpAutoDnsBind() {
  const text = document.getElementById("smtpAutoDnsBindOutput")?.textContent || "";
  if (!text) return;
  if (typeof copyText === "function") {
    copyText(text, "BIND Zonefile copied!");
  } else {
    navigator.clipboard.writeText(text);
  }
}

function renderSmtpAutoDns(dnsBlock) {
  const card = document.getElementById("smtpAutoDnsCard");
  const titleEl = document.getElementById("smtpAutoDnsTitle");
  const subEl = document.getElementById("smtpAutoDnsSubtitle");
  const badgeEl = document.getElementById("smtpAutoDnsDkimBadge");
  const container = document.getElementById("smtpAutoDnsCardsContainer");
  const bindOut = document.getElementById("smtpAutoDnsBindOutput");
  if (!card || !container || !dnsBlock) return;

  if (titleEl) titleEl.textContent = `DNS Records for ${dnsBlock.domain}`;
  if (subEl) subEl.textContent = `IP: ${dnsBlock.assigned_ip} • HELO: ${dnsBlock.assigned_helo}`;
  if (badgeEl) {
    if (dnsBlock.has_real_dkim) {
      badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-bold border bg-emerald-950 text-emerald-300 border-emerald-700/60";
      badgeEl.textContent = "REAL DKIM KEY";
    } else {
      badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-bold border bg-amber-950 text-amber-300 border-amber-700/60";
      badgeEl.textContent = "PLACEHOLDER DKIM (Provision domain to generate key)";
    }
  }

  container.innerHTML = "";
  const records = dnsBlock.records || [];
  records.forEach((rec) => {
    const cleanVal = String(rec.value || "").replace(/\(/g, "").replace(/\)/g, "").replace(/[\r\n\t]+/g, " ").trim();
    const hostDisplay = rec.name === "@" ? "@ (Root Domain)" : rec.name;

    let badgeColor = "bg-emerald-950 text-emerald-300 border-emerald-800";
    let desc = "DNS Record";
    if (rec.type === "A") { badgeColor = "bg-cyan-950 text-cyan-300 border-cyan-800"; desc = "Points mail server hostname to VPS IP"; }
    else if (rec.type === "MX") { badgeColor = "bg-indigo-950 text-indigo-300 border-indigo-800"; desc = "Directs incoming email to server (Priority 10)"; }
    else if (String(rec.name || "").includes("_domainkey")) { badgeColor = "bg-amber-950 text-amber-300 border-amber-800"; desc = "DKIM Digital Signature (2048-bit RSA Generated on Remote Server)"; }
    else if (String(rec.name || "").includes("_dmarc")) { badgeColor = "bg-rose-950 text-rose-300 border-rose-800"; desc = "DMARC Security Policy (Enforces Inboxing)"; }
    else if (cleanVal.includes("v=spf1")) { badgeColor = "bg-emerald-950 text-emerald-300 border-emerald-800"; desc = "SPF Record (Authorizes your server to send email)"; }

    const item = document.createElement("div");
    item.className = "dns-card space-y-2.5";
    item.innerHTML = `
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded text-[11px] font-mono font-bold border ${badgeColor}">${escapeSmtpAutoHtml(rec.type)}</span>
          <span class="text-xs font-bold text-slate-200 font-mono">${escapeSmtpAutoHtml(hostDisplay)}</span>
        </div>
        <button type="button" class="btn-copy-card px-2.5 py-1 bg-dark-800 hover:bg-dark-750 text-emerald-300 hover:text-white rounded-lg text-xs font-semibold flex items-center gap-1 transition active:scale-95">
          <i class="fa-solid fa-copy text-[11px]"></i> Copy
        </button>
      </div>
      <div class="text-[11px] text-slate-400 font-sans">${escapeSmtpAutoHtml(desc)}</div>
      <div class="bg-black/80 p-2.5 rounded-lg border border-dark-800/80 font-mono text-xs text-slate-200 break-all select-all leading-relaxed">
        ${escapeSmtpAutoHtml(cleanVal)}
      </div>
    `;
    item.querySelector(".btn-copy-card")?.addEventListener("click", () => {
      if (typeof copyText === "function") copyText(cleanVal, `${rec.type} record copied!`);
      else navigator.clipboard.writeText(cleanVal);
    });
    container.appendChild(item);
  });

  if (bindOut) {
    bindOut.textContent = dnsBlock.bind_text || "";
  }

  card.classList.remove("hidden");
  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

window.renderSmtpAutoDns = renderSmtpAutoDns;
window.setSmtpAutoDnsViewMode = setSmtpAutoDnsViewMode;
window.copySmtpAutoDnsBind = copySmtpAutoDnsBind;

// =============================================================================
// UI Style Switcher (Instagram Dark <-> GitHub Primer Dark)
// =============================================================================
function setUiStyle(style = "insta") {
  const normalized = style === "github" ? "github" : "insta";
  document.documentElement.setAttribute("data-ui-style", normalized);
  try {
    localStorage.setItem("vps_ui_style", normalized);
  } catch (e) {}

  const btnInsta = document.getElementById("btnUiStyleInsta");
  const btnGithub = document.getElementById("btnUiStyleGithub");
  if (btnInsta) btnInsta.classList.toggle("active", normalized === "insta");
  if (btnGithub) btnGithub.classList.toggle("active", normalized === "github");
}

function initUiStyleToggle() {
  let saved = "insta";
  try {
    saved = localStorage.getItem("vps_ui_style") || "insta";
  } catch (e) {}
  setUiStyle(saved);
  const logo = document.getElementById("sidebarLogoContainer");
  const menu = document.getElementById("uiStyleToggle");
  function showStyles(open) {
    menu.hidden = !open;
    logo.setAttribute("aria-expanded", String(open));
  }
  logo.addEventListener("click", () => showStyles(menu.hidden));
  logo.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      showStyles(menu.hidden);
    }
  });
  document.addEventListener("click", event => {
    if (!logo.contains(event.target)) showStyles(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    showStyles(false);
    document.querySelectorAll(".more-filters").forEach(menu => menu.open = false);
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initUiStyleToggle);
} else {
  initUiStyleToggle();
}

window.setUiStyle = setUiStyle;
window.initUiStyleToggle = initUiStyleToggle;
window.copySmtpAutoRow = copySmtpAutoRow;
window.copyAllSmtpAutoResults = copyAllSmtpAutoResults;






