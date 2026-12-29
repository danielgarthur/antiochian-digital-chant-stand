import { clearPdf, resizePdf, showPdf } from "./pdf-viewer.js?v=c0c0d9600074";
import { initializePitchPipe } from "./pitch-pipe.js?v=15959e288ffc";

initializePitchPipe();

const elements = Object.fromEntries(
  [
    "schedule", "scheduleDay", "scheduleService", "previousDay", "dateSelect", "nextDay", "dateLabel", "previousService",
    "nextService", "serviceTabs", "previousMusic", "nextMusic",
    "musicSelect", "musicPosition", "settingButton", "pdfCopyButton", "settingsDialog",
    "closeSettings", "settings", "pdfFallbackDialog", "pdfFallbackTitle", "pdfFallbackDescription",
    "closePdfFallback", "keepPdfCopy", "switchPdfCopy", "actionsButton", "actionsDialog", "closeActions",
    "downloadPdf", "downloadDescription", "showBilingualServices", "viewToggle", "notesIcon", "musicIcon",
    "musicPages", "notesPages", "message", "musicControls", "readingControlsButton", "readingModeButton", "readingModeLabel",
    "readingNavigation", "readingShortcuts", "readingHymnButtons", "readingPrevious", "readingNext", "readingViewToggle",
  ].map((id) => [id, document.getElementById(id)])
);

let allServices = [];
let services = [];
let datedDays = [];
let serviceIndex = -1;
let musicIndex = 0;
let settingIndex = 0;
let viewMode = "notes";
const landscapePhone = window.matchMedia("(orientation: landscape) and (max-height: 500px) and (max-width: 1000px)");
let readingModeEnabled = true;
let activeMusicUrl = null;
let activeNotesUrl = null;
const POSITION_STORAGE_KEY = "antiochian-chant-stand:positions:v1";
const POSITION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_SAVED_POSITIONS = 100;
const POSITION_SAVE_DELAY_MS = 1000;
const ORIGINAL_PDF_STORAGE_KEY = "antiochian-chant-stand:original-pdfs:v1";
const SHOW_BILINGUAL_STORAGE_KEY = "antiochian-chant-stand:show-bilingual-services:v1";
const savedPositions = loadSavedPositions();
const originalPdfOverrides = loadOriginalPdfOverrides();
let showBilingualServices = loadShowBilingualServices();
let viewportWidth = window.innerWidth;
let scrollFrame = null;
let resizeTimer = null;
let restoreGeneration = 0;
let restoringPosition = false;
let positionSaveTimer = null;
let positionsDirty = false;

// Earlier entries win. Settings not listed here keep their source-document order.
const PREFERRED_SETTINGS = ["STAM", "CROW", "KARAM", "EL MASSIH", "CHANT"];

function loadOriginalPdfOverrides() {
  try {
    const urls = JSON.parse(localStorage.getItem(ORIGINAL_PDF_STORAGE_KEY));
    return new Set(Array.isArray(urls) ? urls.filter((url) => typeof url === "string") : []);
  } catch {
    return new Set();
  }
}

function saveOriginalPdfOverrides() {
  try {
    localStorage.setItem(ORIGINAL_PDF_STORAGE_KEY, JSON.stringify([...originalPdfOverrides]));
  } catch {
    // The fallback still works for this page load when storage is unavailable.
  }
}

function musicPdfUrl(link) {
  if (!link) return null;
  return originalPdfOverrides.has(link.url) && link.fallbackUrl
    ? link.fallbackUrl
    : link.url;
}

function loadShowBilingualServices() {
  try {
    return localStorage.getItem(SHOW_BILINGUAL_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function saveShowBilingualServices() {
  try {
    localStorage.setItem(SHOW_BILINGUAL_STORAGE_KEY, String(showBilingualServices));
  } catch {
    // The preference still applies for this page load when storage is unavailable.
  }
}

function isBilingualService(service) {
  return service.type.startsWith("BILINGUAL_");
}

function validSavedPosition(position, now) {
  if (
    !position || !Number.isInteger(position.page) || position.page < 0
    || !Number.isFinite(position.updatedAt)
    || position.updatedAt < now - POSITION_TTL_MS
    || position.updatedAt > now + 24 * 60 * 60 * 1000
  ) return false;
  if (position.page === 0) return Number.isFinite(position.offset) && position.offset >= 0;
  return Number.isFinite(position.progress);
}

function normalizedPositionEntries(entries, now = Date.now()) {
  const newestByUrl = new Map();
  if (Array.isArray(entries)) {
    entries.forEach((entry) => {
      if (!Array.isArray(entry) || typeof entry[0] !== "string") return;
      const [url, position] = entry;
      if (!validSavedPosition(position, now)) return;
      const normalized = position.page === 0
        ? { page: 0, offset: position.offset, updatedAt: position.updatedAt }
        : { page: position.page, progress: position.progress, updatedAt: position.updatedAt };
      const existing = newestByUrl.get(url);
      if (!existing || normalized.updatedAt > existing.updatedAt) {
        newestByUrl.set(url, normalized);
      }
    });
  }
  return [...newestByUrl.entries()]
    .sort((left, right) => right[1].updatedAt - left[1].updatedAt)
    .slice(0, MAX_SAVED_POSITIONS);
}

function loadSavedPositions() {
  let stored;
  try {
    stored = localStorage.getItem(POSITION_STORAGE_KEY);
  } catch (error) {
    console.warn("Could not load saved reading positions.", error);
    return new Map();
  }
  if (!stored) return new Map();

  let entries;
  try {
    entries = normalizedPositionEntries(JSON.parse(stored)?.entries);
  } catch (error) {
    console.warn("Could not parse saved reading positions.", error);
    try {
      localStorage.removeItem(POSITION_STORAGE_KEY);
    } catch {
      // Storage can be disabled even if an earlier read succeeded.
    }
    return new Map();
  }

  try {
    if (entries.length) {
      localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify({ entries }));
    } else {
      localStorage.removeItem(POSITION_STORAGE_KEY);
    }
  } catch (error) {
    console.warn("Could not prune saved reading positions.", error);
  }
  return new Map(entries);
}

function persistSavedPositions() {
  if (positionSaveTimer !== null) {
    clearTimeout(positionSaveTimer);
    positionSaveTimer = null;
  }
  if (!positionsDirty) return;
  positionsDirty = false;

  const entries = normalizedPositionEntries([...savedPositions.entries()]);
  savedPositions.clear();
  entries.forEach(([url, position]) => savedPositions.set(url, position));
  try {
    if (entries.length) {
      localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify({ entries }));
    } else {
      localStorage.removeItem(POSITION_STORAGE_KEY);
    }
  } catch (error) {
    console.warn("Could not save reading positions.", error);
  }
}

function savePosition(url, position) {
  savedPositions.set(url, { ...position, updatedAt: Date.now() });
  positionsDirty = true;
  if (positionSaveTimer !== null) clearTimeout(positionSaveTimer);
  positionSaveTimer = setTimeout(persistSavedPositions, POSITION_SAVE_DELAY_MS);
}

function preferredSettingIndex(piece) {
  if (!piece?.links.length) return 0;
  let bestIndex = 0;
  let bestRank = Infinity;
  piece.links.forEach((link, index) => {
    const [setting] = link.setting.split("·", 1);
    const rank = PREFERRED_SETTINGS.indexOf(setting.trim().toUpperCase());
    if (rank >= 0 && rank < bestRank) {
      bestIndex = index;
      bestRank = rank;
    }
  });
  return bestIndex;
}

const localDate = () => {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
};

const servicesOn = (day) => services.filter((service) => service.date === day);

function updateDateOptions() {
  datedDays = [...new Set(services.map((service) => service.date).filter(Boolean))];
  elements.dateSelect.replaceChildren(
    ...datedDays.map((day) => new Option(
      day === localDate() ? `Today — ${formatDay(day)}` : formatDay(day),
      day
    ))
  );
}

function preferredService(candidates, predicate) {
  return candidates.find((service) => !service.type.startsWith("BILINGUAL_") && predicate(service))
    || candidates.find(predicate);
}

function preferredOrthros(candidates) {
  return preferredService(candidates, (service) => service.type === "ORTHROS" || service.type.endsWith("_ORTHROS"));
}

function preferredLiturgy(candidates) {
  return preferredService(candidates, (service) => (
    service.type === "READ"
    || service.type === "LITURGY"
    || service.type.includes("DIVINE_LITURGY")
  ));
}

function preferredGreatVespers(candidates) {
  return preferredService(candidates, (service) => (
    service.type === "GREAT_VESPERS"
    || service.type === "VESP"
    || service.type.endsWith("_GREAT_VESPERS")
  ));
}

function preferredServiceForDay(candidates, day) {
  const dayOfWeek = new Date(`${day}T12:00:00Z`).getUTCDay();
  const orthros = preferredOrthros(candidates);
  const liturgy = preferredLiturgy(candidates);
  const greatVespers = preferredGreatVespers(candidates);
  return dayOfWeek === 6
    ? greatVespers || orthros || liturgy || candidates[0]
    : orthros || liturgy || greatVespers || candidates[0];
}

function formatDay(value) {
  if (!value) return "Other music";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  }).format(new Date(`${value}T12:00:00Z`));
}

function chooseInitialService() {
  if (!services.length) return -1;
  const todayServices = servicesOn(localDate());
  if (todayServices.length) {
    return services.indexOf(preferredServiceForDay(todayServices, localDate()));
  }
  const dated = services.filter((service) => service.date);
  const future = dated.find((service) => service.date > localDate());
  return services.indexOf(future || dated[dated.length - 1] || services[0]);
}

function applyServiceVisibility() {
  const selectedService = services[serviceIndex];
  const selectedDay = selectedService?.date;
  services = showBilingualServices
    ? [...allServices]
    : allServices.filter((service) => !isBilingualService(service));
  updateDateOptions();

  let nextIndex = selectedService ? services.indexOf(selectedService) : -1;
  if (nextIndex < 0 && selectedDay) {
    const sameDay = servicesOn(selectedDay);
    const nonBilingualType = selectedService?.type.replace(/^BILINGUAL_/, "");
    const matchingService = nonBilingualType === selectedService?.type
      ? undefined
      : sameDay.find((service) => service.type === nonBilingualType);
    if (sameDay.length) {
      nextIndex = services.indexOf(matchingService || preferredServiceForDay(sameDay, selectedDay));
    }
  }
  if (nextIndex < 0) nextIndex = chooseInitialService();

  const selectionChanged = selectedService !== services[nextIndex];
  serviceIndex = nextIndex;
  if (selectionChanged) {
    musicIndex = 0;
    settingIndex = preferredSettingIndex(services[serviceIndex]?.music[0]);
  }
}

function setService(index) {
  rememberPosition(viewMode);
  serviceIndex = index;
  const music = services[serviceIndex]?.music || [];
  musicIndex = 0;
  settingIndex = preferredSettingIndex(music[musicIndex]);
  render("push");
}

function selectDay(day) {
  const candidates = servicesOn(day);
  if (!candidates.length) return;
  setService(services.indexOf(preferredServiceForDay(candidates, day)));
}

function moveDay(offset) {
  const service = services[serviceIndex];
  const currentDayIndex = datedDays.indexOf(service?.date);
  const newDay = datedDays[currentDayIndex + offset];
  if (!newDay) return;
  selectDay(newDay);
}

function moveService(offset) {
  const service = services[serviceIndex];
  const dayServices = servicesOn(service?.date);
  const target = dayServices[dayServices.indexOf(service) + offset];
  if (target) {
    setService(services.indexOf(target));
  }
}

function updateServiceScrollAffordance() {
  const { clientWidth, scrollLeft, scrollWidth } = elements.serviceTabs;
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
  elements.serviceTabs.classList.toggle("can-scroll-left", scrollLeft > 1);
  elements.serviceTabs.classList.toggle("can-scroll-right", scrollLeft < maxScrollLeft - 1);
}

function revealSelectedService(behavior = "auto", restoreFocus = false) {
  const selectedTab = elements.serviceTabs.querySelector('[aria-selected="true"]');
  if (!selectedTab) return;
  if (restoreFocus) selectedTab?.focus({ preventScroll: true });
  const stripBounds = elements.serviceTabs.getBoundingClientRect();
  const tabBounds = selectedTab.getBoundingClientRect();
  const centeredLeft = elements.serviceTabs.scrollLeft
    + tabBounds.left - stripBounds.left
    - (elements.serviceTabs.clientWidth - tabBounds.width) / 2;
  elements.serviceTabs.scrollTo({ left: centeredLeft, behavior });
  updateServiceScrollAffordance();
}

function focusAdjacentServiceTab(currentTab, offset) {
  const tabs = [...elements.serviceTabs.querySelectorAll('[role="tab"]')];
  const currentIndex = tabs.indexOf(currentTab);
  const target = tabs[currentIndex + offset];
  if (!target) return;
  target.focus();
  target.click();
}

function moveMusic(offset) {
  const music = services[serviceIndex]?.music || [];
  if (!music.length) return;
  rememberPosition("music");
  musicIndex = (musicIndex + offset + music.length) % music.length;
  settingIndex = preferredSettingIndex(music[musicIndex]);
  render("push");
}

function pagesFor(mode) {
  return mode === "notes" ? elements.notesPages : elements.musicPages;
}

function urlFor(mode) {
  return mode === "notes" ? activeNotesUrl : activeMusicUrl;
}

function setReadingControlsVisible(visible) {
  elements.musicControls.hidden = !visible;
  elements.readingShortcuts.hidden = visible;
  const label = visible ? "Hide controls" : "Show controls";
  elements.readingControlsButton.setAttribute("aria-label", label);
  elements.readingControlsButton.title = label;
  elements.readingControlsButton.setAttribute("aria-expanded", String(visible));
  if (!visible) elements.schedule.open = false;
}

function updateReadingMode() {
  const available = landscapePhone.matches;
  const active = available && readingModeEnabled;
  elements.readingModeButton.hidden = !available;
  elements.readingModeLabel.textContent = active ? "Exit reading mode" : "Enter reading mode";
  const wasActive = document.body.classList.contains("reading-mode");
  if (active === wasActive) return;
  document.body.classList.toggle("reading-mode", active);
  elements.readingNavigation.hidden = !active;
  setReadingControlsVisible(!active);
}

function readingLine() {
  // The overlay can come and go without changing the document's scroll anchor.
  return document.body.classList.contains("reading-mode")
    ? 0
    : elements.musicControls.getBoundingClientRect().bottom;
}

function rememberPosition(mode) {
  const pages = pagesFor(mode);
  const url = urlFor(mode);
  if (!url || pages.hidden) return;
  const shells = [...pages.querySelectorAll(".pdf-page-shell")];
  if (!shells.length) return;

  // Anchor the first unobscured line to a page and a proportional position in
  // that page. Unlike a raw pixel offset, this remains meaningful when tablet
  // rotation changes the rendered page height.
  const line = readingLine();
  let shell = null;
  for (const candidate of shells) {
    if (candidate.getBoundingClientRect().top > line) break;
    shell = candidate;
  }

  if (!shell) {
    savePosition(url, { page: 0, offset: window.scrollY });
    return;
  }

  const bounds = shell.getBoundingClientRect();
  savePosition(url, {
    page: Number(shell.dataset.page),
    progress: bounds.height ? (line - bounds.top) / bounds.height : 0,
  });
}

function restorePosition(mode, url) {
  const pages = pagesFor(mode);
  const generation = ++restoreGeneration;
  restoringPosition = true;
  if (viewMode !== mode || urlFor(mode) !== url) {
    restoringPosition = false;
    return;
  }

  // Restore before the browser paints the newly selected view. Waiting for
  // animation frames here exposes the scroll clamp caused by hiding a long
  // document, which looks like the PDF flashing over the sticky controls.
  const savedPosition = savedPositions.get(url);
  let top = 0;
  if (savedPosition?.page === 0) {
    top = savedPosition.offset;
  } else if (savedPosition) {
    const shell = pages.querySelector(`[data-page="${savedPosition.page}"]`);
    if (shell) {
      const bounds = shell.getBoundingClientRect();
      top = window.scrollY + bounds.top
        + savedPosition.progress * bounds.height - readingLine();
    }
  }
  window.scrollTo({ top });
  requestAnimationFrame(() => {
    if (generation !== restoreGeneration) return;
    restoringPosition = false;
    rememberPosition(mode);
  });
}

window.addEventListener("scroll", () => {
  if (restoringPosition || resizeTimer !== null || window.innerWidth !== viewportWidth) return;
  if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = null;
    if (!restoringPosition && window.innerWidth === viewportWidth) rememberPosition(viewMode);
  });
}, { passive: true });

function flushCurrentPosition() {
  if (scrollFrame !== null) {
    cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
  }
  rememberPosition(viewMode);
  persistSavedPositions();
}

window.addEventListener("pagehide", flushCurrentPosition);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushCurrentPosition();
});

function updateDocumentLayout() {
  updateReadingMode();
  resizePdf(elements.musicPages);
  resizePdf(elements.notesPages);
}

function scheduleDocumentResize() {
  restoringPosition = true;
  if (scrollFrame !== null) {
    cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
  }
  if (resizeTimer !== null) clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    resizeTimer = null;
    viewportWidth = window.innerWidth;
    updateDocumentLayout();
    const url = urlFor(viewMode);
    if (url) restorePosition(viewMode, url);
    else restoringPosition = false;
    updateServiceScrollAffordance();
  }, 100);
}

window.addEventListener("resize", () => {
  if (window.innerWidth !== viewportWidth) scheduleDocumentResize();
});

function loadView(url, mode, loadingText) {
  const pages = pagesFor(mode);
  const message = viewMode === mode ? elements.message : null;
  const onLink = mode === "notes" ? selectMusicLink : null;
  showPdf(url, pages, message, loadingText, onLink).then(() => {
    if (viewMode === mode) restorePosition(mode, url);
  });
}

function safeFilenamePart(value) {
  return String(value || "PDF")
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function updateViewActions() {
  const service = services[serviceIndex];
  const piece = service?.music[musicIndex];
  const link = piece?.links[settingIndex];
  const url = urlFor(viewMode);
  elements.readingHymnButtons.hidden = viewMode !== "music" || !service || service.music.length < 2;
  elements.readingViewToggle.hidden = viewMode === "notes" ? !link : !service?.url;
  elements.downloadPdf.hidden = !url;
  if (!url) {
    elements.downloadPdf.removeAttribute("href");
    elements.downloadPdf.removeAttribute("download");
    return;
  }

  const parts = viewMode === "notes"
    ? [service.date, service.label]
    : [service.date, piece?.title, link?.setting];
  const filename = parts.filter(Boolean).map(safeFilenamePart).join("-");
  elements.downloadPdf.href = url;
  elements.downloadPdf.download = `${filename || "chant-stand"}.pdf`;
  elements.downloadDescription.textContent = viewMode === "notes"
    ? `Save ${service.label}`
    : `Save ${piece.title}${link?.setting ? ` — ${link.setting}` : ""}`;
}

function normalizedUrl(value) {
  try {
    return new URL(value, window.location.href).href;
  } catch {
    return value;
  }
}

function selectMusicLink(annotation) {
  const music = services[serviceIndex]?.music || [];
  const candidates = [];
  music.forEach((piece, pieceIndex) => {
    piece.links.forEach((link, linkIndex) => {
      if (normalizedUrl(link.sourceUrl) === normalizedUrl(annotation.url)) {
        candidates.push({ link, pieceIndex, linkIndex });
      }
    });
  });
  if (!candidates.length) return false;

  const samePage = candidates.filter(({ link }) => link.sourcePage === annotation.page);
  const matches = samePage.length ? samePage : candidates;
  const selected = matches.reduce((closest, candidate) => {
    if (candidate.link.sourceTop == null || annotation.top == null) return closest;
    if (closest.link.sourceTop == null) return candidate;
    return Math.abs(candidate.link.sourceTop - annotation.top)
      < Math.abs(closest.link.sourceTop - annotation.top) ? candidate : closest;
  });

  musicIndex = selected.pieceIndex;
  settingIndex = selected.linkIndex;
  updateUrl("push", "music");
  setViewMode("music");
  render("none");
  return true;
}

function setViewMode(nextMode) {
  if (nextMode === viewMode) return;
  rememberPosition(viewMode);
  pagesFor(viewMode).hidden = true;
  viewMode = nextMode;
  pagesFor(viewMode).hidden = false;
  document.body.classList.toggle("notes-mode", viewMode === "notes");
  if (!elements.readingNavigation.hidden) setReadingControlsVisible(false);
  const toggleLabel = viewMode === "notes" ? "Return to music" : "Show service notes";
  elements.notesIcon.toggleAttribute("hidden", viewMode === "notes");
  elements.musicIcon.toggleAttribute("hidden", viewMode !== "notes");
  elements.viewToggle.setAttribute("aria-label", toggleLabel);
  elements.viewToggle.title = toggleLabel;
  elements.readingViewToggle.setAttribute("aria-label", toggleLabel);
  elements.readingViewToggle.title = toggleLabel;
}

function switchView() {
  const nextMode = viewMode === "music" ? "notes" : "music";
  const service = services[serviceIndex];
  const piece = service?.music[musicIndex];
  if (nextMode === "notes" && !service?.url) return;
  if (nextMode === "music" && !piece?.links[settingIndex]) return;

  setViewMode(nextMode);

  const url = viewMode === "notes" ? `./${service.url}` : `./${musicPdfUrl(piece.links[settingIndex])}`;
  if (viewMode === "notes") activeNotesUrl = url;
  else activeMusicUrl = url;
  loadView(url, viewMode, viewMode === "notes" ? "Loading notes…" : "Loading music…");
  updateViewActions();
  updateUrl("push");
}

function render(historyMode = "none") {
  const service = services[serviceIndex];
  if (!service) {
    clearPdf(elements.musicPages, elements.message, "No services are available yet.");
    clearPdf(elements.notesPages, null, "");
    updateViewActions();
    return;
  }
  const dayPosition = datedDays.indexOf(service.date);
  const piece = service.music[musicIndex];
  elements.viewToggle.disabled = !service.url;

  elements.dateLabel.textContent = formatDay(service.date);
  elements.dateSelect.value = service.date || "";
  const compactDay = service.date === localDate() ? "Today" : formatDay(service.date);
  elements.scheduleDay.textContent = compactDay;
  elements.scheduleService.textContent = service.label;
  const restoreTabFocus = elements.serviceTabs.contains(document.activeElement);
  elements.serviceTabs.replaceChildren(
    ...servicesOn(service.date).map((item) => {
      const selected = item === service;
      const button = document.createElement("button");
      const label = document.createElement("span");
      button.type = "button";
      button.className = `service-tab${selected ? " selected" : ""}`;
      label.className = "service-tab-label";
      label.textContent = item.label;
      button.append(label);
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      button.addEventListener("click", () => setService(services.indexOf(item)));
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        focusAdjacentServiceTab(button, event.key === "ArrowLeft" ? -1 : 1);
      });
      return button;
    })
  );
  requestAnimationFrame(() => {
    const behavior = historyMode === "push" && !matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "smooth"
      : "auto";
    revealSelectedService(behavior, restoreTabFocus);
  });
  elements.previousDay.disabled = dayPosition <= 0;
  elements.nextDay.disabled = dayPosition < 0 || dayPosition >= datedDays.length - 1;
  const dayServices = servicesOn(service.date);
  const servicePosition = dayServices.indexOf(service);
  elements.previousService.disabled = servicePosition <= 0;
  elements.nextService.disabled = servicePosition >= dayServices.length - 1;
  const previousService = dayServices[servicePosition - 1];
  const nextService = dayServices[servicePosition + 1];
  elements.previousService.setAttribute(
    "aria-label",
    previousService ? `Previous service: ${previousService.label}, ${formatDay(previousService.date)}` : "Previous service"
  );
  elements.nextService.setAttribute(
    "aria-label",
    nextService ? `Next service: ${nextService.label}, ${formatDay(nextService.date)}` : "Next service"
  );

  elements.musicSelect.replaceChildren(
    ...service.music.map((item, index) => {
      const option = new Option(`${index + 1}. ${item.title}`, String(index), false, index === musicIndex);
      return option;
    })
  );
  elements.musicSelect.disabled = !service.music.length;
  elements.musicPosition.textContent = service.music.length
    ? `${musicIndex + 1} of ${service.music.length}`
    : "No linked music in this service";
  elements.previousMusic.disabled = !service.music.length;
  elements.nextMusic.disabled = !service.music.length;
  elements.settings.replaceChildren();

  if (viewMode === "notes" && service.url) {
    const notesUrl = `./${service.url}`;
    activeNotesUrl = notesUrl;
    loadView(notesUrl, "notes", "Loading notes…");
  }

  if (!piece) {
    elements.settingButton.hidden = true;
    elements.pdfCopyButton.hidden = true;
    if (elements.settingsDialog.open) elements.settingsDialog.close();
    clearPdf(
      elements.musicPages,
      viewMode === "music" ? elements.message : null,
      "No linked music was found in this service."
    );
    updateViewActions();
    updateUrl(historyMode);
    return;
  }

  elements.settingButton.hidden = piece.links.length < 2;
  elements.settingButton.textContent = `${piece.links[settingIndex].setting} ▾`;
  elements.settingButton.setAttribute(
    "aria-label",
    `Setting: ${piece.links[settingIndex].setting}. Choose another setting`
  );
  const selectedLink = piece.links[settingIndex];
  const usingOriginal = Boolean(selectedLink.fallbackUrl && originalPdfOverrides.has(selectedLink.url));
  elements.pdfCopyButton.hidden = !selectedLink.fallbackUrl;
  elements.pdfCopyButton.classList.toggle("original-active", usingOriginal);
  elements.pdfCopyButton.textContent = usingOriginal ? "Original PDF" : "Having trouble?";
  elements.pdfCopyButton.setAttribute("aria-pressed", String(usingOriginal));
  elements.pdfCopyButton.setAttribute(
    "aria-label",
    usingOriginal
      ? "Original PDF is active. Open PDF options"
      : "Having trouble with this PDF? Open PDF options"
  );

  piece.links.forEach((link, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `setting${index === settingIndex ? " selected" : ""}`;
    button.textContent = link.setting;
    button.setAttribute("aria-pressed", String(index === settingIndex));
    button.addEventListener("click", () => {
      rememberPosition("music");
      settingIndex = index;
      elements.settingsDialog.close();
      render("push");
    });
    elements.settings.append(button);
  });
  const musicUrl = `./${musicPdfUrl(selectedLink)}`;
  activeMusicUrl = musicUrl;
  loadView(musicUrl, "music", "Loading music…");

  updateViewActions();
  updateUrl(historyMode);
}

function updateUrl(mode, targetView = viewMode) {
  const service = services[serviceIndex];
  if (!service) return;
  const parameters = new URLSearchParams({
    date: service.date || "",
    service: service.type,
    music: String(musicIndex),
    setting: String(settingIndex),
    view: targetView,
  });
  const url = `${location.pathname}?${parameters}`;
  const currentUrl = `${location.pathname}${location.search}`;
  if (url === currentUrl) return;
  if (mode === "push") history.pushState(null, "", url);
  else if (mode === "replace") history.replaceState(null, "", url);
}

function restoreUrlChoice() {
  const parameters = new URLSearchParams(location.search);
  const day = parameters.get("date");
  const type = parameters.get("service");
  const match = services.findIndex((service) => service.date === day && service.type === type);
  serviceIndex = match >= 0 ? match : chooseInitialService();
  if (serviceIndex < 0) return;

  const requestedMusic = Number(parameters.get("music"));
  const lastMusic = Math.max(services[serviceIndex].music.length - 1, 0);
  musicIndex = Number.isInteger(requestedMusic) ? Math.min(Math.max(requestedMusic, 0), lastMusic) : 0;
  const piece = services[serviceIndex].music[musicIndex];
  const requestedSetting = parameters.has("setting") ? Number(parameters.get("setting")) : NaN;
  const lastSetting = Math.max((piece?.links.length || 1) - 1, 0);
  settingIndex = Number.isInteger(requestedSetting)
    ? Math.min(Math.max(requestedSetting, 0), lastSetting)
    : preferredSettingIndex(piece);

  const requestedView = parameters.get("view");
  const nextView = requestedView === "music" && piece?.links[settingIndex] ? "music" : "notes";
  setViewMode(nextView);
}

elements.previousDay.addEventListener("click", () => moveDay(-1));
elements.nextDay.addEventListener("click", () => moveDay(1));
elements.dateSelect.addEventListener("change", (event) => selectDay(event.target.value));
elements.previousService.addEventListener("click", () => moveService(-1));
elements.nextService.addEventListener("click", () => moveService(1));
elements.serviceTabs.addEventListener("scroll", updateServiceScrollAffordance, { passive: true });
elements.schedule.addEventListener("toggle", () => {
  if (!elements.schedule.open) return;
  requestAnimationFrame(() => revealSelectedService());
});
elements.previousMusic.addEventListener("click", () => moveMusic(-1));
elements.nextMusic.addEventListener("click", () => moveMusic(1));
elements.musicSelect.addEventListener("change", (event) => {
  rememberPosition("music");
  musicIndex = Number(event.target.value);
  settingIndex = preferredSettingIndex(services[serviceIndex]?.music[musicIndex]);
  render("push");
});
elements.settingButton.addEventListener("click", () => elements.settingsDialog.showModal());
elements.actionsButton.addEventListener("click", () => elements.actionsDialog.showModal());
landscapePhone.addEventListener("change", scheduleDocumentResize);
elements.readingPrevious.addEventListener("click", () => moveMusic(-1));
elements.readingNext.addEventListener("click", () => moveMusic(1));
elements.readingViewToggle.addEventListener("click", switchView);
elements.readingControlsButton.addEventListener("click", () => {
  setReadingControlsVisible(elements.musicControls.hidden);
});
elements.readingModeButton.addEventListener("click", () => {
  elements.actionsDialog.close();
  rememberPosition(viewMode);
  readingModeEnabled = !readingModeEnabled;
  updateDocumentLayout();
  const url = urlFor(viewMode);
  if (url) restorePosition(viewMode, url);
  const focusTarget = readingModeEnabled ? elements.readingControlsButton : elements.actionsButton;
  focusTarget.focus({ preventScroll: true });
});
elements.closeActions.addEventListener("click", () => elements.actionsDialog.close());
elements.actionsDialog.addEventListener("click", (event) => {
  if (event.target === elements.actionsDialog) elements.actionsDialog.close();
});
elements.downloadPdf.addEventListener("click", () => elements.actionsDialog.close());
elements.showBilingualServices.addEventListener("change", () => {
  rememberPosition(viewMode);
  showBilingualServices = elements.showBilingualServices.checked;
  saveShowBilingualServices();
  applyServiceVisibility();
  if (viewMode === "music" && !services[serviceIndex]?.music[musicIndex]?.links[settingIndex]) {
    setViewMode("notes");
  }
  render("replace");
});
elements.pdfCopyButton.addEventListener("click", () => {
  const link = services[serviceIndex]?.music[musicIndex]?.links[settingIndex];
  if (!link?.fallbackUrl) return;
  const usingOriginal = originalPdfOverrides.has(link.url);
  elements.pdfFallbackTitle.textContent = usingOriginal
    ? "You’re viewing the original PDF"
    : "PDF not displaying correctly?";
  elements.pdfFallbackDescription.textContent = usingOriginal
    ? "This is the unchanged original file. It may load more slowly on this device."
    : "This PDF was adjusted to load faster. If anything looks missing or incorrect, you can open the unchanged original.";
  elements.keepPdfCopy.textContent = usingOriginal ? "Keep original" : "Keep faster version";
  elements.switchPdfCopy.textContent = usingOriginal ? "Switch to faster version" : "Open original";
  elements.pdfFallbackDialog.showModal();
});
elements.closePdfFallback.addEventListener("click", () => elements.pdfFallbackDialog.close());
elements.keepPdfCopy.addEventListener("click", () => elements.pdfFallbackDialog.close());
elements.pdfFallbackDialog.addEventListener("click", (event) => {
  if (event.target === elements.pdfFallbackDialog) elements.pdfFallbackDialog.close();
});
elements.switchPdfCopy.addEventListener("click", () => {
  const link = services[serviceIndex]?.music[musicIndex]?.links[settingIndex];
  if (!link?.fallbackUrl) return;
  const previousUrl = activeMusicUrl;
  rememberPosition("music");
  if (originalPdfOverrides.has(link.url)) originalPdfOverrides.delete(link.url);
  else originalPdfOverrides.add(link.url);
  saveOriginalPdfOverrides();
  const nextUrl = `./${musicPdfUrl(link)}`;
  const position = savedPositions.get(previousUrl);
  if (position) savePosition(nextUrl, position);
  elements.pdfFallbackDialog.close();
  render("none");
});
elements.closeSettings.addEventListener("click", () => elements.settingsDialog.close());
elements.settingsDialog.addEventListener("click", (event) => {
  if (event.target === elements.settingsDialog) elements.settingsDialog.close();
});
elements.viewToggle.addEventListener("click", () => {
  switchView();
  if (!elements.readingNavigation.hidden) elements.readingControlsButton.focus({ preventScroll: true });
});
window.addEventListener("popstate", () => {
  rememberPosition(viewMode);
  if (elements.actionsDialog.open) elements.actionsDialog.close();
  if (elements.settingsDialog.open) elements.settingsDialog.close();
  restoreUrlChoice();
  render("none");
});
updateReadingMode();
try {
  const response = await fetch("./data/music.json", { cache: "no-store" });
  if (!response.ok) throw new Error(`music.json returned ${response.status}`);
  const data = await response.json();
  allServices = data.services || [];
  services = showBilingualServices
    ? [...allServices]
    : allServices.filter((service) => !isBilingualService(service));
  elements.showBilingualServices.checked = showBilingualServices;
  updateDateOptions();
  restoreUrlChoice();
  render("replace");
} catch (error) {
  console.error(error);
  clearPdf(elements.musicPages, elements.message, "The music library could not be loaded. Try reloading the page.");
}
