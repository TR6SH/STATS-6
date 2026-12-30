const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const DBKEY = "trashstats_v2_scrobbles";
const FAVKEY = "trashstats_v2_favs";

function readLocal(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

let scrobbles = readLocal(DBKEY);
let favorites = readLocal(FAVKEY);
let currentKind = "all";
let chartKind = "artists";
let searchTimer = null;
let fb = null, auth = null, store = null, user = null;
let currentArtist = null;
let currentAlbum = null;
let currentAlbumTracks = [];
let mbRequestQueue = Promise.resolve();
let lastMBRequestAt = 0;

const cfg = window.TRASHSTATS_FIREBASE;

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function notify(message) {
  const toast = $("#toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => toast.classList.remove("show"), 2300);
}

function page(id) {
  $$(".page").forEach(p => p.classList.toggle("active", p.id === id));
  $$(".nav").forEach(n => n.classList.toggle("active", n.dataset.page === id));
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (id === "charts") renderChart();
  if (id === "friends") loadFriends();
  if (id === "profile") {
    loadProfile();
    installBackupPanel();
  }
}

$$("[data-page]").forEach(button => {
  button.addEventListener("click", () => page(button.dataset.page));
});

function refreshOpenAlbumStats() {
  if (!currentAlbum || !$("#album").classList.contains("active")) return;
  const total = albumScrobbles(currentAlbum.artist, currentAlbum.title).length;
  const totalNode = $("#albumTotal");
  if (totalNode) totalNode.textContent = total;
  const list = $("#albumTracks");
  if (!list) return;
  list.querySelectorAll("[data-track-index]").forEach(button => {
    const track = currentAlbumTracks[Number(button.dataset.trackIndex)];
    if (!track) return;
    const count = trackScrobbleCount(currentAlbum.artist, currentAlbum.title, track.title);
    const small = button.parentElement.querySelector(".rowmain small");
    if (small) small.textContent = count + " scrobble" + (count > 1 ? "s" : "");
  });
}

function persist() {
  localStorage.setItem(DBKEY, JSON.stringify(scrobbles));
  render();
  refreshOpenAlbumStats();
  if (user && store) syncScrobbles().catch(() => notify("Synchronisation impossible pour le moment."));
}

function dt(item) {
  const date = new Date(item.date + "T" + item.time);
  return Number.isNaN(date.getTime()) ? `${item.date || ""} ${item.time || ""}` :
    date.toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
}

function musicKey(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function albumScrobbles(artist, album) {
  const a = musicKey(artist), b = musicKey(album);
  const matching = scrobbles.filter(item => musicKey(item.artist) === a && musicKey(item.album) === b);
  return [...new Map(matching.map(item => [item.playGroupId || item.id, item])).values()];
}

function trackScrobbleCount(artist, album, track) {
  const a = musicKey(artist), b = musicKey(album), t = musicKey(track);
  return scrobbles.filter(item => musicKey(item.artist) === a &&
    musicKey(item.album) === b && musicKey(item.track) === t).length;
}

function renderRecentAlbums(sortedScrobbles) {
  const target = $("#recentAlbums");
  if (!target) return;
  const seen = new Set(), albums = [];
  for (const item of sortedScrobbles) {
    if (!item.album) continue;
    const key = musicKey(item.artist) + "|" + musicKey(item.album);
    if (seen.has(key)) continue;
    seen.add(key);
    const plays = albumScrobbles(item.artist, item.album);
    albums.push({ artist: item.artist, title: item.album, album: item.album,
      type: "Album", year: "", image: "", id: "local-" + key,
      count: plays.length, lastPlayed: item.date + " " + item.time });
    if (albums.length >= 6) break;
  }
  target.innerHTML = albums.map((album, index) => `
    <button class="recent-album" type="button" data-recent-album="${index}">
      <span class="recent-album-cover">♫</span>
      <span class="recent-album-info"><b>${esc(album.title)}</b>
        <small>${esc(album.artist)}</small></span>
      <span class="recent-album-count">${album.count} scrobble${album.count > 1 ? "s" : ""}</span>
    </button>`).join("") || '<p class="muted">Tes albums écoutés apparaîtront ici.</p>';
  target.querySelectorAll("[data-recent-album]").forEach(button => {
    button.addEventListener("click", () => openAlbum(albums[Number(button.dataset.recentAlbum)]));
  });
}

function row(item, actions = true) {
  return `<div class="rowitem">
    <div class="cover">♫</div>
    <div class="rowmain">
      <b>${esc(item.track)}</b>
      <small>${esc(item.artist)}${item.album ? " · " + esc(item.album) : ""} · ${esc(dt(item))}</small>
    </div>
    ${actions ? `<div class="rowactions">
      <button class="tiny" onclick="editScrobble('${esc(item.id)}')" aria-label="Modifier">✎</button>
      <button class="tiny" onclick="deleteScrobble('${esc(item.id)}')" aria-label="Supprimer">✕</button>
    </div>` : ""}
  </div>`;
}

function render() {
  const artists = new Set(scrobbles.map(s => (s.artist || "").toLowerCase()));
  const albums = new Set(scrobbles.filter(s => s.album).map(s =>
    ((s.artist || "") + "|" + s.album).toLowerCase()
  ));

  $("#statScrobbles").textContent = scrobbles.length;
  $("#statArtists").textContent = artists.size;
  $("#statAlbums").textContent = albums.size;
  const listeningEvents = new Set(scrobbles.map(s => s.playGroupId || s.id)).size;
  $("#statTime").textContent = (listeningEvents * 3 / 60).toFixed(1) + "h";

  const sorted = [...scrobbles].sort((a, b) =>
    ((b.date || "") + (b.time || "")).localeCompare((a.date || "") + (a.time || ""))
  );

  $("#recent").innerHTML = sorted.slice(0, 5).map(s => row(s, false)).join("") ||
    "Aucun scrobble pour le moment.";
  renderRecentAlbums(sorted);
  $("#historyRows").innerHTML = sorted.map(s => row(s)).join("") ||
    "Ton historique est vide.";
  $("#historyCount").textContent = scrobbles.length + " écoute" + (scrobbles.length > 1 ? "s" : "");

  const top = rank("artists").slice(0, 5);
  $("#topArtists").innerHTML = top.map((item, index) => `
    <div class="rowitem">
      <div class="cover">${index + 1}</div>
      <div class="rowmain"><b>${esc(item.name)}</b>
      <small>${item.count} scrobble${item.count > 1 ? "s" : ""}</small></div>
    </div>`).join("") || "Tes écoutes apparaîtront ici.";

  renderChart();
  $("#accountShortcut").textContent = user ? (user.displayName || user.email || "Mon compte") : "Connexion";
}

function deleteScrobble(id) {
  if (!confirm("Supprimer cette écoute ?")) return;
  scrobbles = scrobbles.filter(s => s.id !== id);
  persist();
  notify("Scrobble supprimé");
}

function editScrobble(id) {
  const item = scrobbles.find(s => s.id === id);
  if (!item) return;
  $("#editId").value = id;
  $("#editArtist").value = item.artist || "";
  $("#editTrack").value = item.track || "";
  $("#editAlbum").value = item.album || "";
  $("#editDate").value = item.date || "";
  $("#editTime").value = item.time || "";
  $("#editDialog").showModal();
}

$("#closeEdit").onclick = () => $("#editDialog").close();

$("#editForm").onsubmit = event => {
  event.preventDefault();
  const item = scrobbles.find(s => s.id === $("#editId").value);
  if (!item) return;
  Object.assign(item, {
    artist: $("#editArtist").value.trim(),
    track: $("#editTrack").value.trim(),
    album: $("#editAlbum").value.trim(),
    date: $("#editDate").value,
    time: $("#editTime").value
  });
  $("#editDialog").close();
  persist();
  notify("Écoute modifiée");
};

function rank(type) {
  const map = new Map();

  for (const item of scrobbles) {
    const key = type === "artists" ? item.artist :
      type === "albums" ? `${item.artist} — ${item.album || "Album inconnu"}` :
      `${item.artist} — ${item.track}`;

    if (type === "albums" && !item.album) continue;

    const value = map.get(key) || {
      name: key, count: 0, artist: item.artist, album: item.album, track: item.track
    };
    value.count++;
    map.set(key, value);
  }

  return [...map.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 100);
}

function renderChart() {
  const names = { artists: "artistes", albums: "albums", tracks: "morceaux" };
  $("#chartTitle").textContent = "Top 100 " + names[chartKind];
  const data = rank(chartKind);
  $("#chartInfo").textContent = data.length + " résultat" + (data.length > 1 ? "s" : "");
  $("#chartRows").innerHTML = data.map((item, index) => `
    <div class="rowitem">
      <div class="cover">${index + 1}</div>
      <div class="rowmain"><b>${esc(item.name)}</b>
      <small>${item.count} écoute${item.count > 1 ? "s" : ""}</small></div>
    </div>`).join("") || "Ajoute des scrobbles pour construire tes classements.";
}

$$("[data-chart]").forEach(button => {
  button.onclick = () => {
    chartKind = button.dataset.chart;
    $$("[data-chart]").forEach(x => x.classList.toggle("active", x === button));
    renderChart();
  };
});

function makeId() {
  return crypto.randomUUID ? crypto.randomUUID() :
    "ts-" + Date.now() + "-" + Math.random().toString(36).slice(2);
}

function saveScrobble(item) {
  const now = new Date();
  const credited = Array.isArray(item.artists) && item.artists.length
    ? item.artists
    : [item.artist || item.title || ""];
  const artistPairs = credited.map(a => {
    const name = typeof a === "string" ? a : (a?.name || "");
    const mbid = typeof a === "object" ? (a?.id || "") : "";
    return [musicKey(name), { name: name.trim(), mbid }];
  }).filter(([key, value]) => key && value.name);
  const artists = [...new Map(artistPairs).values()];
  if (!artists.length) return;
  const playGroupId = item.playGroupId || makeId();
  const date = now.toISOString().slice(0, 10);
  const time = now.toTimeString().slice(0, 5);
  const existing = new Set(scrobbles.filter(s => s.playGroupId === playGroupId).map(s => musicKey(s.artist)));
  for (const artist of artists) {
    if (existing.has(musicKey(artist.name))) continue;
    scrobbles.push({
      id: makeId(), playGroupId,
      artist: artist.name,
      artistMBID: artist.mbid || "",
      track: item.track || item.title || "",
      album: item.album || "",
      date, time
    });
  }
  persist();
  notify(artists.length > 1 ? artists.length + " scrobbles ajoutés (un par artiste) !" : "Scrobble ajouté !");
}

function favToggle(item) {
  const index = favorites.findIndex(x => x.id === item.id);
  if (index >= 0) favorites.splice(index, 1);
  else favorites.push(item);
  localStorage.setItem(FAVKEY, JSON.stringify(favorites));
  notify(index >= 0 ? "Favori retiré" : "Ajouté aux favoris");
}

function isFav(id) {
  return favorites.some(x => x.id === id);
}

function card(item) {
  const safe = JSON.stringify(item).replace(/</g, "\\u003c").replace(/'/g, "&#39;");
  return `<article class="result">
    ${item.image ? `<img src="${esc(item.image)}" alt="" loading="lazy">` :
      `<div class="cover" style="width:100%;aspect-ratio:1;font-size:35px">♫</div>`}
    <h3>${esc(item.title)}</h3>
    <p>${esc(item.artist || item.type || "")}${item.year ? " · " + esc(item.year) : ""}</p>
    <div class="resultbuttons">
      ${item.type === "Artiste" ?
        `<button class="tiny" onclick='openArtist(${safe})'>Discographie</button>` :
        item.type === "Album" ? `<button class="tiny" onclick='openAlbum(${safe})'>Ouvrir l’album</button>` :
        `<button class="tiny" onclick='addFromLibrary(${safe})'>＋ Scrobble</button>`}
      <button class="tiny" onclick='favToggle(${safe})'>${isFav(item.id) ? "♥" : "♡"}</button>
    </div>
  </article>`;
}

function splitArtistCredits(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];
  // Découpe les séparateurs de collaboration courants, sans découper les noms composés.
  const parts = raw.split(/\s+(?:feat(?:uring)?\.?|ft\.?|with)\s+|\s+x\s+|\s*&\s*|\s*;\s*/i)
    .map(name => name.trim()).filter(Boolean);
  return [...new Map(parts.map(name => [musicKey(name), name])).values()];
}

function addFromLibrary(item) {
  if (item.type === "Album") {
    openAlbum(item);
  } else {
    const artists = Array.isArray(item.artists) && item.artists.length
      ? item.artists : splitArtistCredits(item.artist).map(name => ({ name }));
    saveScrobble({ artist: item.artist, artists, track: item.title, album: item.album || "" });
  }
}

async function searchCatalog(query) {
  $("#catalogResults").className = "resultgrid";
  $("#catalogResults").innerHTML = '<p class="muted">Recherche en cours…</p>';

  const jobs = [];
  if (currentKind === "all" || currentKind === "artist") {
    jobs.push((async () => {
      // MusicBrainz reste la source prioritaire ; iTunes sert de secours si son API est inaccessible.
      try {
        const response = await fetch("https://musicbrainz.org/ws/2/artist/?query=" +
          encodeURIComponent(query) + "&fmt=json&limit=15", { headers: { Accept: "application/json" } });
        if (!response.ok) throw new Error("MusicBrainz HTTP " + response.status);
        const data = await response.json();
        const found = (data.artists || []).map(a => ({
          id: "mb-" + a.id, mbid: a.id, title: a.name, artist: "Artiste",
          type: "Artiste", year: a["life-span"]?.begin?.slice(0, 4) || "", image: ""
        }));
        if (found.length) return found;
      } catch (error) { console.warn("Recherche artistes MusicBrainz indisponible, secours iTunes", error); }
      const fallback = await fetch("https://itunes.apple.com/search?term=" +
        encodeURIComponent(query) + "&entity=allArtist&limit=20");
      if (!fallback.ok) throw new Error("Recherche artistes indisponible (HTTP " + fallback.status + ")");
      const data = await fallback.json();
      return (data.results || []).filter(a => a.artistName).map(a => ({
        id: "itunes-artist-" + (a.artistId || musicKey(a.artistName)),
        title: a.artistName, artist: "Artiste", type: "Artiste", year: "", image: ""
      }));
    })());
  }
  if (currentKind === "all" || currentKind === "album") {
    jobs.push(fetch("https://itunes.apple.com/search?term=" +
      encodeURIComponent(query) + "&entity=album&limit=30")
      .then(r => r.json()).then(data => (data.results || []).filter(a => a.collectionId && a.collectionName && a.artistName).map(a => ({
        id: "alb-" + a.collectionId, title: a.collectionName, artist: a.artistName,
        type: "Album", album: a.collectionName, year: a.releaseDate?.slice(0, 4),
        image: a.artworkUrl100?.replace("100x100", "600x600"),
        collectionId: a.collectionId
      }))));
  }
  if (currentKind === "all" || currentKind === "track") {
    jobs.push(fetch("https://itunes.apple.com/search?term=" +
      encodeURIComponent(query) + "&entity=song&limit=35")
      .then(r => r.json()).then(data => (data.results || []).map(a => ({
        id: "trk-" + a.trackId, title: a.trackName, artist: a.artistName,
        artists: splitArtistCredits(a.artistName).map(name => ({ name })),
        type: "Morceau", album: a.collectionName, year: a.releaseDate?.slice(0, 4),
        image: a.artworkUrl100?.replace("100x100", "600x600")
      }))));
  }

  try {
    const settled = await Promise.allSettled(jobs);
    const groups = settled.filter(result => result.status === "fulfilled").map(result => result.value);
    const items = groups.flat();
    $("#catalogResults").innerHTML = items.map(card).join("") ||
      '<p class="muted">Aucun résultat trouvé.</p>';
    const artistItems = items.filter(item => item.type === "Artiste" && !item.image);
    for (const item of artistItems.slice(0, 8)) {
      const photo = await ensureArtistPhoto(item);
      if (!photo) continue;
      const button = [...$("#catalogResults").querySelectorAll("button")].find(b =>
        b.getAttribute("onclick")?.includes(item.mbid || item.title));
      if (button) {
        const image = button.closest(".result")?.querySelector("img");
        if (image) image.src = photo;
        else {
          const placeholder = button.closest(".result")?.querySelector(".cover");
          if (placeholder) {
            const img = document.createElement("img");
            img.src = photo; img.alt = "Photo de " + item.title; img.loading = "lazy";
            placeholder.replaceWith(img);
          }
        }
      }
    }
  } catch {
    $("#catalogResults").innerHTML =
      '<p class="muted">Catalogue indisponible. Vérifie ta connexion puis réessaie.</p>';
  }
}

$("#catalogSearch").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const query = $("#catalogSearch").value.trim();
  searchTimer = setTimeout(() => {
    if (query) searchCatalog(query);
    else $("#catalogResults").innerHTML = '<p class="muted">Recherche dans le catalogue musical.</p>';
  }, 450);
});

$$("[data-kind]").forEach(button => {
  button.onclick = () => {
    currentKind = button.dataset.kind;
    $$("[data-kind]").forEach(x => x.classList.toggle("active", x === button));
    if ($("#catalogSearch").value.trim()) searchCatalog($("#catalogSearch").value.trim());
  };
});

/* Discographie : regroupement, tri et navigation vers les albums */
function releaseCategory(group) {
  const primary = (group["primary-type"] || "").toLowerCase();
  const secondary = (group["secondary-types"] || []).map(x => x.toLowerCase());
  if (secondary.includes("live")) return "Albums live";
  if (secondary.includes("compilation")) return "Compilations";
  if (secondary.includes("soundtrack")) return "Bandes originales";
  if (secondary.includes("mixtape/street")) return "Mixtapes";
  if (primary === "album") return "Albums studio";
  if (primary === "ep") return "EP";
  if (primary === "single") return "Singles";
  return "Autres sorties";
}

function mbJSON(url) {
  const request = async () => {
    // Une seule requête à la fois pour respecter la limite MusicBrainz.
    const wait = Math.max(0, 1100 - (Date.now() - lastMBRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    lastMBRequestAt = Date.now();
    let response;
    try {
      response = await fetch(url, { method: "GET", mode: "cors", cache: "no-store" });
    } catch (error) {
      throw new Error("Connexion à MusicBrainz impossible (réseau ou accès navigateur). " + (error?.message || ""));
    }
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.text()).slice(0, 180); } catch {}
      throw new Error("MusicBrainz a répondu HTTP " + response.status + (detail ? " : " + detail : ""));
    }
    try { return await response.json(); }
    catch { throw new Error("Réponse MusicBrainz illisible (JSON invalide)."); }
  };
  const queued = mbRequestQueue.then(request, request);
  mbRequestQueue = queued.catch(() => {});
  return queued;
}

function artistCreditHasMBID(credit, mbid) {
  return Array.isArray(credit) && credit.some(part => part?.artist?.id === mbid);
}

function coverArtURL(mbid) {
  return mbid ? `https://coverartarchive.org/release-group/${encodeURIComponent(mbid)}/front-250` : "";
}

async function resolveReleaseGroup(artistName, albumTitle, artistMBID = "") {
  const query = `releasegroup:"${albumTitle.replace(/["\\]/g, "\\$&")}" AND artist:"${artistName.replace(/["\\]/g, "\\$&")}"`;
  const data = await mbJSON("https://musicbrainz.org/ws/2/release-group/?query=" +
    encodeURIComponent(query) + "&fmt=json&limit=20");
  const groups = data["release-groups"] || [];
  const titleKey = musicKey(albumTitle), artistKey = musicKey(artistName);
  return groups.find(group => musicKey(group.title) === titleKey &&
    (artistMBID ? artistCreditHasMBID(group["artist-credit"], artistMBID) :
      (group["artist-credit"] || []).some(part => musicKey(part?.name || part?.artist?.name) === artistKey))) || null;
}

async function getITunesTracklist(album) {
  // Secours catalogue : on exige une correspondance exacte du titre et de l’artiste,
  // puis on récupère les morceaux depuis l'identifiant de collection iTunes.
  const term = encodeURIComponent(`${album.title} ${album.artist}`);
  const searchResponse = await fetch(`https://itunes.apple.com/search?term=${term}&entity=album&limit=50`);
  if (!searchResponse.ok) throw new Error("Recherche iTunes indisponible");
  const searchData = await searchResponse.json();
  const titleKey = musicKey(album.title), artistKey = musicKey(album.artist);
  const candidates = (searchData.results || []).filter(item => item.collectionId &&
    musicKey(item.collectionName) === titleKey && musicKey(item.artistName) === artistKey);
  if (!candidates.length) throw new Error("Aucune édition iTunes correspondant exactement à cet album");

  // Préférer une édition dont le nombre de pistes est annoncé ; conserver les éditions
  // distinctes plutôt que de fusionner des versions standard et Deluxe.
  candidates.sort((a, b) => (b.trackCount || 0) - (a.trackCount || 0));
  for (const candidate of candidates) {
    const response = await fetch(`https://itunes.apple.com/lookup?id=${candidate.collectionId}&entity=song&limit=200`);
    if (!response.ok) continue;
    const data = await response.json();
    const tracks = (data.results || []).filter(item => item.wrapperType === "track" && item.trackName)
      .sort((a, b) => (a.discNumber || 1) - (b.discNumber || 1) || (a.trackNumber || 0) - (b.trackNumber || 0));
    if (!tracks.length) continue;
    return {
      tracks: tracks.map(track => ({
        title: track.trackName,
        artist: track.artistName || album.artist,
        artists: splitArtistCredits(track.artistName || album.artist).map(name => ({ name })),
        album: track.collectionName || album.title,
        number: track.trackNumber || 0,
        disc: track.discNumber || 1
      })),
      release: { title: candidate.collectionName, date: candidate.releaseDate || "" },
      groupId: album.mbid || ""
    };
  }
  throw new Error("Aucune tracklist iTunes exploitable pour cet album");
}

async function getMusicBrainzTracklist(album) {
  let groupId = album.mbid || "";
  if (!groupId) {
    const group = await resolveReleaseGroup(album.artist, album.title, album.artistMBID || "");
    groupId = group?.id || "";
  }
  if (!groupId) throw new Error("Album non vérifié dans MusicBrainz");

  const groupData = await mbJSON(`https://musicbrainz.org/ws/2/release-group/${encodeURIComponent(groupId)}?inc=releases&fmt=json`);
  // Ces releases viennent directement du release-group demandé : leur appartenance est déjà établie.
  const releases = (groupData.releases || []).filter(release =>
    release.status === "Official" && release.id
  );
  if (!releases.length) throw new Error("Aucune édition officielle trouvée");
  releases.sort((a, b) => {
    const preferred = release => (release.country === "US" ? 0 : release.country === "GB" ? 1 : 2);
    return preferred(a) - preferred(b) || (a.date || "9999").localeCompare(b.date || "9999");
  });

  let chosen = null, releaseData = null;
  for (const release of releases.slice(0, 5)) {
    try {
      const details = await mbJSON(`https://musicbrainz.org/ws/2/release/${encodeURIComponent(release.id)}?inc=recordings&fmt=json`);
      const tracks = (details.media || []).flatMap((medium, mediumIndex) =>
        (medium.tracks || []).map(track => ({
          title: track.title || track.recording?.title || "",
          artist: album.artist,
          artists: (track.recording?.["artist-credit"] || track["artist-credit"] || [])
            .map(part => part?.artist ? { name: part.artist.name, id: part.artist.id || "" } : null)
            .filter(Boolean),
          album: album.title,
          number: track.position || 0,
          disc: medium.position || mediumIndex + 1
        })));
      if (tracks.length) { chosen = release; releaseData = tracks; break; }
    } catch (error) { console.warn("Édition MusicBrainz ignorée", error); }
  }
  if (!releaseData?.length) throw new Error("Tracklist vérifiée indisponible");
  return { tracks: releaseData, release: chosen, groupId };
}


async function getVerifiedTracklist(album) {
  try {
    return await getMusicBrainzTracklist(album);
  } catch (error) {
    console.warn("Tracklist MusicBrainz indisponible, essai iTunes", error);
    return await getITunesTracklist(album);
  }
}

async function findArtistPhoto(artistName) {
  if (!artistName) return "";
  try {
    const url = "https://commons.wikimedia.org/w/api.php?action=query&generator=search" +
      "&gsrsearch=" + encodeURIComponent(artistName + " musician portrait") +
      "&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url&iiurlwidth=700&format=json&origin=*";
    const response = await fetch(url);
    if (!response.ok) return "";
    const data = await response.json();
    const pages = Object.values(data.query?.pages || {});
    const candidates = pages.filter(p => /\.(jpe?g|png|webp)$/i.test(p.title || "") && p.imageinfo?.[0]?.thumburl);
    const preferred = candidates.find(p => /portrait|press|photo|artist/i.test(p.title || "")) || candidates[0];
    return preferred?.imageinfo?.[0]?.thumburl || "";
  } catch {
    return "";
  }
}

async function ensureArtistPhoto(artist) {
  if (!artist || artist.image) return artist?.image || "";
  const photo = await findArtistPhoto(artist.title || artist.name || "");
  if (photo) artist.image = photo;
  return photo;
}

function addHomeButton(id) {
  const section = $("#" + id);
  if (!section || section.querySelector(".ts-home")) return;
  const button = document.createElement("button");
  button.className = "textbtn ts-home";
  button.textContent = "⌂ Accueil";
  button.addEventListener("click", () => page("home"));
  section.prepend(button);
}

async function openArtist(artist) {
  currentArtist = artist;
  page("artist");
  addHomeButton("artist");

  $("#artistContent").innerHTML = `
    <div class="hero">
      ${artist.image ? `<img src="${esc(artist.image)}" alt="">` : ""}
      <div>
        <p class="eyebrow">ARTISTE</p>
        <h1>${esc(artist.title)}</h1>
        <p class="muted">Discographie classée par type et par date.</p>
        <button class="tiny" id="artistFav">${isFav(artist.id) ? "♥ Favori" : "♡ Ajouter aux favoris"}</button>
      </div>
    </div>
    <article class="panel">
      <div class="panelhead"><h2>Discographie</h2><span class="muted">MusicBrainz</span></div>
      <div id="discography"><p class="muted">Chargement…</p></div>
    </article>`;

  $("#artistFav").onclick = () => {
    favToggle(artist);
    $("#artistFav").textContent = isFav(artist.id) ? "♥ Favori" : "♡ Ajouter aux favoris";
  };

  const heroImage = $("#artistContent .hero img");
  if (!artist.image) {
    const photo = await ensureArtistPhoto(artist);
    if (photo && $("#artistContent .hero")) {
      const img = document.createElement("img");
      img.src = photo;
      img.alt = "Photo de " + artist.title;
      $("#artistContent .hero").prepend(img);
    }
  }
  await loadDiscography(artist);
}

async function loadDiscography(artist) {
  const target = $("#discography");
  try {
    let mbid = artist.mbid;
    if (!mbid) {
      const search = await mbJSON("https://musicbrainz.org/ws/2/artist/?query=" +
        encodeURIComponent(`artist:"${artist.title}"`) + "&fmt=json&limit=10");
      const exact = (search.artists || []).filter(item => musicKey(item.name) === musicKey(artist.title));
      mbid = exact[0]?.id;
    }
    if (!mbid) throw new Error("Artiste introuvable ou ambigu");
    artist.mbid = mbid;

    const base = "https://musicbrainz.org/ws/2/release-group/?artist=" + encodeURIComponent(mbid) + "&fmt=json&limit=100";
    let groups = [];
    let offset = 0;
    let total = 0;
    // Pagination MusicBrainz : jusqu'à 500 sorties, par lots de 100.
    do {
      let data;
      try {
        data = await mbJSON(base + "&offset=" + offset);
      } catch (error) {
        if (offset === 0) throw error;
        console.warn("Pagination MusicBrainz interrompue à", offset, error);
        break;
      }
      const batch = data["release-groups"] || [];
      total = Number(data["release-group-count"] || data.count || batch.length);
      groups.push(...batch);
      offset += batch.length;
      if (!batch.length || batch.length < 100 || offset >= Math.min(total, 500)) break;
    } while (offset < 500);
    groups = groups.filter(group =>
      group.id && ["album", "ep", "single"].includes((group["primary-type"] || "").toLowerCase())
    );
    const unique = [...new Map(groups.map(group => [group.id, group])).values()];
    if (!unique.length) {
      target.innerHTML = '<p class="muted">Aucune sortie confirmée pour cet artiste dans MusicBrainz.</p>';
      return;
    }

    unique.sort((a, b) => (b["first-release-date"] || "").localeCompare(a["first-release-date"] || ""));
    const enriched = unique.map(group => ({
      id: "mbalbum-" + group.id, mbid: group.id, artistMBID: mbid,
      title: group.title, artist: artist.title,
      type: releaseCategory(group), year: group["first-release-date"] || "",
      image: coverArtURL(group.id), collectionId: null
    }));

    const categories = ["Albums studio", "Mixtapes", "EP", "Singles", "Albums live", "Compilations", "Bandes originales", "Autres sorties"];
    target.innerHTML = categories.map(category => {
      const list = enriched.filter(item => item.type === category);
      if (!list.length) return "";
      return `<section class="disc-section">
        <h3>${esc(category)} <small>${list.length}</small></h3>
        <div class="disc-list">
          ${list.map((album, index) => `
            <button class="disc-row" type="button" data-disc-index="${category}-${index}">
              ${album.image ? `<img src="${esc(album.image)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'disc-placeholder',textContent:'♫'}))">` :
                `<span class="disc-placeholder">♫</span>`}
              <span class="disc-info"><b>${esc(album.title)}</b><small>${esc(album.year || "Date inconnue")}</small></span>
              <span class="disc-open">Ouvrir →</span>
            </button>`).join("")}
        </div>
      </section>`;
    }).join("");

    categories.forEach(category => {
      enriched.filter(item => item.type === category).forEach((album, index) => {
        const button = target.querySelector(`[data-disc-index="${category}-${index}"]`);
        if (button) button.addEventListener("click", () => openAlbum(album));
      });
    });
  } catch (error) {
    console.error("TRASHSTATS — erreur discographie MusicBrainz :", error);
    target.innerHTML = `<p class="muted">${esc(error?.message || "Erreur inconnue pendant la récupération du catalogue.")}<br><small>Réessaie dans quelques instants. Aucun faux album ne sera affiché.</small></p>`;
  }
}

async function openAlbum(album) {
  currentAlbum = album;
  currentAlbumTracks = [];
  page("album");
  addHomeButton("album");
  const total = albumScrobbles(album.artist, album.title).length;

  $("#albumContent").innerHTML = `
    <div class="hero album-hero">
      ${album.image ? `<img src="${esc(album.image)}" alt="" onerror="this.style.display='none'">` : ""}
      <div>
        <p class="eyebrow">${esc(album.type || "ALBUM")}</p>
        <h1>${esc(album.title)}</h1>
        <p class="muted">${esc(album.artist)} · ${esc(album.year || "")}</p>
        <div class="album-total"><b id="albumTotal">${total}</b><span>SCROBBLES AU TOTAL</span></div>
        <button class="tiny" id="albumFav">${isFav(album.id) ? "♥ Favori" : "♡ Ajouter aux favoris"}</button>
      </div>
    </div>
    <article class="panel">
      <div class="panelhead"><h2>Tracklist</h2><span class="muted" id="trackCount">Vérification en cours…</span></div>
      <div id="albumTracks" class="rows"><p class="muted">Recherche d'une édition officielle et de sa tracklist…</p></div>
    </article>`;

  $("#albumFav").onclick = () => {
    favToggle(album);
    $("#albumFav").textContent = isFav(album.id) ? "♥ Favori" : "♡ Ajouter aux favoris";
  };

  try {
    const result = await getVerifiedTracklist(album);
    album.mbid = result.groupId;
    currentAlbumTracks = result.tracks;
    const list = $("#albumTracks");
    $("#trackCount").textContent = currentAlbumTracks.length + " morceaux · édition officielle";
    const edition = document.createElement("p");
    edition.className = "footnote album-edition";
    edition.textContent = "Édition : " + (result.release.title || album.title) +
      (result.release.date ? " · " + result.release.date : "");
    list.before(edition);

    list.innerHTML = currentAlbumTracks.map((track, index) => {
      const count = trackScrobbleCount(album.artist, album.title, track.title);
      return `<div class="rowitem track-row">
        <div class="cover">${track.disc > 1 ? track.disc + "·" : ""}${track.number || index + 1}</div>
        <div class="rowmain"><b>${esc(track.title)}</b><small>${count} scrobble${count > 1 ? "s" : ""}</small></div>
        <button class="tiny" type="button" data-track-index="${index}">＋ Scrobble</button>
      </div>`;
    }).join("");

    list.querySelectorAll("[data-track-index]").forEach(button => {
      button.addEventListener("click", () => {
        const track = currentAlbumTracks[Number(button.dataset.trackIndex)];
        saveScrobble({ ...track, artists: track.artists?.length ? track.artists : [track.artist] });
        button.textContent = "✓ Ajouté";
        button.disabled = true;
      });
    });
  } catch (error) {
    console.error(error);
    $("#trackCount").textContent = "Non vérifiée";
    $("#albumTracks").innerHTML = '<p class="muted">Nous n’avons pas trouvé de tracklist officielle vérifiable pour cet album. Aucune liste approximative ne sera affichée.</p>';
  }
}

/* Sauvegarde JSON et CSV, import fusionné sans doublons */
function backupPayload() {
  return {
    format: "TRASHSTATS_BACKUP",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: {
      scrobbles,
      favorites,
      profile: {
        username: $("#username")?.value || "",
        bio: $("#bio")?.value || "",
        isPublic: $("#isPublic")?.checked || false
      }
    }
  };
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function exportJSON() {
  const date = new Date().toISOString().slice(0, 10);
  downloadFile("trashstats-sauvegarde-" + date + ".json",
    JSON.stringify(backupPayload(), null, 2), "application/json");
  notify("Sauvegarde JSON exportée !");
}

function exportCSV() {
  const columns = ["id", "artist", "track", "album", "date", "time"];
  const quote = value => '"' + String(value ?? "").replace(/"/g, '""') + '"';
  const lines = [
    columns.join(","),
    ...scrobbles.map(item => columns.map(key => quote(item[key])).join(","))
  ];
  downloadFile("trashstats-historique.csv", "\uFEFF" + lines.join("\r\n"),
    "text/csv;charset=utf-8");
  notify("Historique CSV exporté !");
}

function scrobbleKey(item) {
  return [item.artist, item.track, item.album, item.date, item.time]
    .map(value => String(value || "").trim().toLowerCase()).join("|");
}

function mergeScrobbles(incoming) {
  const existing = new Set(scrobbles.map(scrobbleKey));
  let added = 0;

  for (const item of incoming) {
    if (!item || !item.artist || !item.track || !item.date || !item.time) continue;
    const key = scrobbleKey(item);
    if (existing.has(key)) continue;

    scrobbles.push({
      id: item.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
      artist: String(item.artist),
      track: String(item.track),
      album: String(item.album || ""),
      date: String(item.date),
      time: String(item.time)
    });
    existing.add(key);
    added++;
  }
  return added;
}

function importJSON(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const backup = JSON.parse(reader.result);
      if (backup.format !== "TRASHSTATS_BACKUP" ||
          !Array.isArray(backup.data?.scrobbles) ||
          !Array.isArray(backup.data?.favorites)) {
        throw new Error("Format invalide");
      }

      const added = mergeScrobbles(backup.data.scrobbles);
      const favoriteIds = new Set(favorites.map(x => x.id));
      for (const favorite of backup.data.favorites) {
        if (favorite?.id && !favoriteIds.has(favorite.id)) {
          favorites.push(favorite);
          favoriteIds.add(favorite.id);
        }
      }

      localStorage.setItem(FAVKEY, JSON.stringify(favorites));
      persist();
      notify(added + " nouvelle(s) écoute(s) importée(s).");
    } catch (error) {
      console.error(error);
      notify("Sauvegarde JSON invalide.");
    }
  };
  reader.readAsText(file);
}

function parseCSV(source) {
  const rows = [];
  let row = [], value = "", quoted = false;

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"' && quoted && source[i + 1] === '"') {
      value += '"'; i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(value); value = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(value);
      if (row.some(x => x !== "")) rows.push(row);
      row = []; value = "";
    } else {
      value += char;
    }
  }
  row.push(value);
  if (row.some(x => x !== "")) rows.push(row);
  return rows;
}

function importCSV(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const rows = parseCSV(String(reader.result).replace(/^\uFEFF/, ""));
      const headers = (rows.shift() || []).map(x => x.trim().toLowerCase());
      const index = key => headers.indexOf(key);

      if (index("artist") < 0 || index("track") < 0 ||
          index("date") < 0 || index("time") < 0) {
        throw new Error("Colonnes requises absentes");
      }

      const incoming = rows.map(row => ({
        id: index("id") >= 0 ? row[index("id")] : "",
        artist: row[index("artist")] || "",
        track: row[index("track")] || "",
        album: index("album") >= 0 ? row[index("album")] || "" : "",
        date: row[index("date")] || "",
        time: row[index("time")] || ""
      }));

      const added = mergeScrobbles(incoming);
      persist();
      notify(added + " nouvelle(s) écoute(s) importée(s).");
    } catch (error) {
      console.error(error);
      notify("Fichier CSV invalide.");
    }
  };
  reader.readAsText(file);
}

function installBackupPanel() {
  const panel = document.querySelector("#profile .formpanel");
  if (!panel || $("#backupPanel")) return;

  const section = document.createElement("section");
  section.id = "backupPanel";
  section.className = "backup-panel";
  section.innerHTML = `
    <h2>Sauvegarde & restauration</h2>
    <p class="muted">Garde tes écoutes et tes favoris même si TRASHSTATS évolue.</p>
    <div class="backup-buttons">
      <button class="primary" id="exportJSON">↓ Sauvegarder en JSON</button>
      <button class="tiny" id="exportCSV">↓ Exporter l'historique CSV</button>
      <button class="tiny" id="importJSONButton">↑ Importer une sauvegarde JSON</button>
      <button class="tiny" id="importCSVButton">↑ Importer un historique CSV</button>
    </div>
    <input type="file" id="jsonFile" accept=".json,application/json" hidden>
    <input type="file" id="csvFile" accept=".csv,text/csv" hidden>
    <p class="footnote">L'import fusionne les données et ignore les écoutes déjà présentes.</p>`;
  panel.appendChild(section);

  $("#exportJSON").onclick = exportJSON;
  $("#exportCSV").onclick = exportCSV;
  $("#importJSONButton").onclick = () => $("#jsonFile").click();
  $("#importCSVButton").onclick = () => $("#csvFile").click();
  $("#jsonFile").onchange = event => {
    if (event.target.files[0]) importJSON(event.target.files[0]);
    event.target.value = "";
  };
  $("#csvFile").onchange = event => {
    if (event.target.files[0]) importCSV(event.target.files[0]);
    event.target.value = "";
  };
}

/* Firebase : activation uniquement après configuration personnelle */
function initFirebase() {
  if (!cfg?.enabled || !window.firebase || cfg.config?.apiKey === "REMPLACER") {
    $("#modeLabel").textContent = "MODE LOCAL";
    return;
  }

  try {
    fb = firebase.initializeApp(cfg.config);
    auth = firebase.auth();
    store = firebase.firestore();

    auth.onAuthStateChanged(async currentUser => {
      user = currentUser;
      if (user) {
        $("#modeLabel").textContent = "CONNECTÉ";
        $("#accountState").innerHTML = "<b>Compte connecté</b><p>Synchronisation et espace amis activés.</p>";
        $("#emailForm").hidden = true;
        $("#googleLogin").hidden = true;
        $("#logout").hidden = false;
        await loadCloudData();
      } else {
        $("#modeLabel").textContent = "MODE LOCAL";
        $("#accountState").innerHTML = "<b>Mode local</b><p>Connecte-toi pour synchroniser tes scrobbles et utiliser les amis.</p>";
        $("#emailForm").hidden = false;
        $("#googleLogin").hidden = false;
        $("#logout").hidden = true;
      }
      render();
    });
  } catch (error) {
    console.error(error);
    notify("Configuration Firebase à vérifier");
  }
}

$("#emailForm").onsubmit = async event => {
  event.preventDefault();
  if (!auth) {
    notify("Firebase doit être configuré avant la connexion.");
    return;
  }
  const email = $("#email").value.trim();
  const password = $("#password").value;
  try {
    await auth.signInWithEmailAndPassword(email, password).catch(error => {
      if (error.code === "auth/user-not-found" || error.code === "auth/invalid-credential") {
        return auth.createUserWithEmailAndPassword(email, password);
      }
      throw error;
    });
    notify("Connexion réussie");
  } catch (error) {
    notify("Connexion impossible : " + error.message);
  }
};

$("#googleLogin").onclick = async () => {
  if (!auth) {
    notify("Firebase doit être configuré avant la connexion.");
    return;
  }
  try {
    await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
  } catch (error) {
    notify("Connexion Google impossible : " + error.message);
  }
};

$("#logout").onclick = () => auth?.signOut();

async function loadCloudData() {
  if (!user || !store) return;
  try {
    const snapshot = await store.collection("users").doc(user.uid)
      .collection("scrobbles").get();
    if (!snapshot.empty) {
      scrobbles = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      localStorage.setItem(DBKEY, JSON.stringify(scrobbles));
      render();
    }
  } catch (error) {
    console.warn(error);
  }
}

async function syncScrobbles() {
  if (!user || !store) return;
  const batch = store.batch();
  scrobbles.forEach(item => {
    const ref = store.collection("users").doc(user.uid)
      .collection("scrobbles").doc(item.id);
    batch.set(ref, item);
  });
  await batch.commit();
}

async function ensureProfile() {
  if (!user || !store) return null;
  const ref = store.collection("users").doc(user.uid);
  const snapshot = await ref.get();

  if (!snapshot.exists) {
    const base = (user.email || "musicfan").split("@")[0]
      .replace(/[^a-z0-9_]/gi, "").slice(0, 16) || "musicfan";
    await ref.set({
      uid: user.uid,
      username: base + "_" + user.uid.slice(0, 4),
      bio: "",
      isPublic: false,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  }
  return ref;
}

async function loadProfile() {
  if (!user || !store) {
    $("#profileState").textContent = "Connecte-toi pour créer ton profil.";
    $("#profileForm").hidden = true;
    return;
  }

  try {
    const ref = await ensureProfile();
    const data = (await ref.get()).data();
    $("#profileForm").hidden = false;
    $("#profileState").textContent = "Ton profil est privé par défaut.";
    $("#username").value = data.username || "";
    $("#bio").value = data.bio || "";
    $("#isPublic").checked = !!data.isPublic;
  } catch {
    $("#profileState").textContent = "Impossible de charger le profil.";
  }
}

$("#profileForm").onsubmit = async event => {
  event.preventDefault();
  if (!user || !store) return;
  const username = $("#username").value.trim().toLowerCase();

  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    notify("Pseudo : 3 à 20 caractères, lettres, chiffres et _");
    return;
  }

  try {
    const existing = await store.collection("users")
      .where("username", "==", username).get();
    if (existing.docs.some(doc => doc.id !== user.uid)) {
      notify("Ce pseudo est déjà pris.");
      return;
    }

    await store.collection("users").doc(user.uid).set({
      uid: user.uid,
      username,
      bio: $("#bio").value.trim(),
      isPublic: $("#isPublic").checked
    }, { merge: true });

    notify("Profil enregistré");
  } catch (error) {
    notify("Erreur : " + error.message);
  }
};

async function loadFriends() {
  if (!user || !store) {
    $("#friendSearchResults").textContent = "Connecte-toi pour rechercher des utilisateurs.";
    return;
  }

  try {
    const requests = await store.collection("friendRequests")
      .where("to", "==", user.uid).where("status", "==", "pending").get();

    $("#incoming").innerHTML = requests.docs.map(doc => `
      <div class="rowitem">
        <div class="rowmain"><b>Demande d'ami</b>
        <small>${esc(doc.data().fromName || "Utilisateur")}</small></div>
        <button class="tiny" onclick="acceptFriend('${esc(doc.id)}')">Accepter</button>
      </div>`).join("") || "Aucune demande.";

    const friends = await store.collection("users").doc(user.uid)
      .collection("friends").get();

    $("#friendList").innerHTML = friends.docs.map(doc => `
      <div class="rowitem"><div class="cover">♧</div>
      <div class="rowmain"><b>${esc(doc.data().username || "Ami")}</b>
      <small>Ami TRASHSTATS</small></div></div>`).join("") || "Aucun ami pour le moment.";
  } catch (error) {
    console.warn(error);
  }
}

$("#findFriend").onclick = async () => {
  if (!user || !store) {
    notify("Connecte-toi d'abord.");
    return;
  }
  const query = $("#friendSearch").value.trim().toLowerCase();
  if (!query) return;

  try {
    const results = await store.collection("users")
      .where("username", "==", query).limit(5).get();

    $("#friendSearchResults").innerHTML = results.docs
      .filter(doc => doc.id !== user.uid)
      .map(doc => `
        <div class="rowitem"><div class="rowmain">
        <b>@${esc(doc.data().username)}</b>
        <small>${doc.data().isPublic ? "Profil public" : "Profil privé"}</small></div>
        <button class="tiny" onclick="sendFriendRequest('${esc(doc.id)}','${esc(doc.data().username)}')">＋ Ajouter</button>
        </div>`).join("") || "Aucun utilisateur trouvé.";
  } catch {
    notify("Recherche impossible : vérifie les règles Firestore.");
  }
};

async function sendFriendRequest(to, name) {
  if (!user || !store) return;
  try {
    await store.collection("friendRequests").add({
      from: user.uid,
      fromName: user.displayName || user.email?.split("@")[0] || "Utilisateur",
      to,
      status: "pending",
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    notify("Demande envoyée à @" + name);
  } catch {
    notify("Impossible d'envoyer la demande.");
  }
}

async function acceptFriend(id) {
  if (!user || !store) return;
  try {
    const ref = store.collection("friendRequests").doc(id);
    const snapshot = await ref.get();
    const data = snapshot.data();
    if (!data || data.to !== user.uid) return;

    const batch = store.batch();
    batch.set(store.collection("users").doc(user.uid).collection("friends").doc(data.from), {
      uid: data.from, username: data.fromName || "Ami"
    });
    batch.set(store.collection("users").doc(data.from).collection("friends").doc(user.uid), {
      uid: user.uid, username: user.displayName || "Ami"
    });
    batch.update(ref, { status: "accepted" });
    await batch.commit();
    notify("Amitié acceptée");
    loadFriends();
  } catch {
    notify("Impossible d'accepter.");
  }
}

window.openArtist = openArtist;
window.openAlbum = openAlbum;
window.addFromLibrary = addFromLibrary;
window.favToggle = favToggle;
window.editScrobble = editScrobble;
window.deleteScrobble = deleteScrobble;
window.acceptFriend = acceptFriend;
window.sendFriendRequest = sendFriendRequest;
window.exportJSON = exportJSON;
window.exportCSV = exportCSV;

installBackupPanel();
initFirebase();
render();


/* TRASHSTATS — import groupé de captures Deezer (OCR avec validation humaine) */
(() => {
  const openButton = document.querySelector("#openCaptureImport");
  const dialog = document.querySelector("#captureDialog");
  if (!openButton || !dialog) return;
  const picker = document.querySelector("#captureFiles");
  const status = document.querySelector("#captureStatus");
  const review = document.querySelector("#captureReview");
  const confirmButton = document.querySelector("#confirmCaptures");
  let entries = [];
  let tesseractPromise = null;

  function loadOCR() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!tesseractPromise) tesseractPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
      script.onload = () => resolve(window.Tesseract);
      script.onerror = () => reject(new Error("Impossible de charger le moteur OCR. Vérifie ta connexion."));
      document.head.appendChild(script);
    });
    return tesseractPromise;
  }
  const clean = value => String(value || "").replace(/[|•·]/g, " ").replace(/\s+/g, " ").trim();
  function parseDeezerText(raw) {
    const lines = raw.split(/\r?\n/).map(clean).filter(Boolean)
n      .filter(x => !/^(deezer|flow|favoris|playlist|lecture|pause|reprendre|shuffle|répéter)$/i.test(x));
    const noise = /^(deezer|flow|favoris|playlist|lecture|pause|reprendre|shuffle|répéter|\d+:\d+|[-+]?\d+%?)$/i;
    const useful = lines.filter(x => !noise.test(x) && x.length > 1 && x.length < 90);
    // Les interfaces Deezer affichent généralement le titre au-dessus de l'artiste.
    return { track: useful[0] || "", artist: useful[1] || "", album: useful[2] || "" };
  }
  function localDateTime(file) {
    const d = new Date(file.lastModified || Date.now());
    const pad = n => String(n).padStart(2, "0");
    return { date: `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
  }
  function renderReview() {
    review.innerHTML = entries.map((e, i) => `
      <article class="capture-entry ${e.error ? "capture-error" : ""}">
        <div class="capture-entry-head"><b>Capture ${i+1}</b><label class="capture-check"><input type="checkbox" data-capture-check="${i}" ${e.selected ? "checked" : ""}> Ajouter</label></div>
        ${e.error ? `<p class="footnote">${esc(e.error)}</p>` : ""}
        <label>Titre<input data-capture-field="track" data-capture-index="${i}" value="${esc(e.track)}" placeholder="Titre du morceau"></label>
        <label>Artiste(s)<input data-capture-field="artist" data-capture-index="${i}" value="${esc(e.artist)}" placeholder="Artiste(s), séparés par des virgules"></label>
        <label>Album<input data-capture-field="album" data-capture-index="${i}" value="${esc(e.album)}" placeholder="Album (facultatif)"></label>
        <div class="capture-datetime"><label>Date<input type="date" data-capture-field="date" data-capture-index="${i}" value="${e.date}"></label><label>Heure<input type="time" data-capture-field="time" data-capture-index="${i}" value="${e.time}"></label></div>
      </article>`).join("");
    review.querySelectorAll("[data-capture-field]").forEach(input => input.addEventListener("input", () => {
      entries[Number(input.dataset.captureIndex)][input.dataset.captureField] = input.value;
      updateConfirm();
    }));
    review.querySelectorAll("[data-capture-check]").forEach(input => input.addEventListener("change", () => {
      entries[Number(input.dataset.captureCheck)].selected = input.checked; updateConfirm();
    }));
    updateConfirm();
  }
  function updateConfirm() {
    const count = entries.filter(e => e.selected && e.track.trim() && e.artist.trim()).length;
    confirmButton.disabled = count === 0;
    confirmButton.textContent = `Valider les scrobbles (${count})`;
  }
  openButton.addEventListener("click", () => dialog.showModal());
  document.querySelector("#closeCapture").onclick = () => dialog.close();
  document.querySelector("#cancelCapture").onclick = () => dialog.close();
  picker.addEventListener("change", async () => {
    const files = [...(picker.files || [])].filter(f => f.type.startsWith("image/"));
    if (!files.length) return;
    entries = [];
    review.innerHTML = "";
    confirmButton.disabled = true;
    status.textContent = `Préparation de ${files.length} capture(s)…`;
    try {
      const T = await loadOCR();
      const worker = await T.createWorker("fra+eng");
      const seen = new Set();
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        status.textContent = `Analyse de la capture ${i+1}/${files.length}…`;
        let entry = { ...localDateTime(file), track: "", artist: "", album: "", selected: true, error: "" };
        try {
          const bytes = await file.arrayBuffer();
          let fingerprint = "";
          if (window.crypto?.subtle) {
            const digest = await crypto.subtle.digest("SHA-256", bytes);
            fingerprint = [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2,"0")).join("");
          }
          if (fingerprint && seen.has(fingerprint)) { entry.selected = false; entry.error = "Capture identique déjà sélectionnée : doublon décoché."; }
          if (fingerprint) seen.add(fingerprint);
          const result = await worker.recognize(URL.createObjectURL(file));
          Object.assign(entry, parseDeezerText(result.data.text));
          if (!entry.track || !entry.artist) entry.error = "Reconnaissance incertaine : complète ou corrige les champs avant validation.";
        } catch (error) { entry.error = "Lecture impossible : " + (error.message || "erreur OCR"); }
        entries.push(entry);
        renderReview();
      }
      await worker.terminate();
      status.textContent = `${entries.length} capture(s) analysée(s). Vérifie les informations avant validation.`;
    } catch (error) {
      status.textContent = error.message || "Analyse impossible.";
    } finally { picker.value = ""; }
  });
  confirmButton.addEventListener("click", () => {
    const chosen = entries.filter(e => e.selected && e.track.trim() && e.artist.trim());
    const already = new Set(scrobbles.map(s => [musicKey(s.track), musicKey(s.artist), s.date, s.time].join("|")));
    let added = 0, skipped = 0;
    for (const e of chosen) {
      const artists = e.artist.split(/\s*(?:,|;|\s+feat\.?\s+|\s+ft\.?\s+|\s+&\s+|\s+ x \s+)/i).map(name => name.trim()).filter(Boolean);
      const unique = [...new Map(artists.map(name => [musicKey(name), name])).values()];
      const date = e.date || new Date().toISOString().slice(0,10);
      const time = e.time || "12:00";
      const group = makeId();
      for (const artist of unique) {
        const key = [musicKey(e.track), musicKey(artist), date, time].join("|");
        if (already.has(key)) { skipped++; continue; }
        already.add(key);
        scrobbles.push({ id: makeId(), playGroupId: group, artist, track: e.track.trim(), album: e.album.trim(), date, time });
        added++;
      }
    }
    if (added) persist();
    dialog.close();
    entries = []; review.innerHTML = "";
    notify(`${added} scrobble(s) ajouté(s)${skipped ? ` · ${skipped} doublon(s) ignoré(s)` : ""}`);
  });
})();
