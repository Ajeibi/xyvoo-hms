/*
 * Fills the data-free offline shell (/hms/<hotel>/offline/<department>) from this device's own store.
 * The page itself carries no hotel or guest data. This script reads the signed-in person's IndexedDB
 * (named in localStorage by the app) and shows: when the saved copy is from, the saved lines for the
 * department, and the actions not sent yet. Text is always inserted as text, never as HTML.
 */
(function () {
  var body = document.body;
  var slug = body.getAttribute("data-slug") || "";
  var statusEl = document.getElementById("shell-status");
  var copyEl = document.getElementById("shell-copy");
  var listEl = document.getElementById("shell-saved");
  var queueEl = document.getElementById("shell-queue");
  var openEl = document.getElementById("shell-open");

  function el(tag, text, cls) {
    var n = document.createElement(tag);
    if (text) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function hhmm(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  function readAll(db, store) {
    return new Promise(function (resolve) {
      try {
        var r = db.transaction(store).objectStore(store).getAll();
        r.onsuccess = function () {
          resolve(r.result || []);
        };
        r.onerror = function () {
          resolve([]);
        };
      } catch (e) {
        resolve([]);
      }
    });
  }
  function openDb(name) {
    return new Promise(function (resolve) {
      var req = indexedDB.open(name);
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        resolve(null);
      };
    });
  }

  function setStatus() {
    var online = navigator.onLine;
    statusEl.textContent = online ? "Connection is back" : "Offline";
    statusEl.className = "chip " + (online ? "chip-ok" : "chip-off");
    openEl.hidden = !online;
  }
  window.addEventListener("online", setStatus);
  window.addEventListener("offline", setStatus);
  setStatus();

  var pointer = null;
  try {
    pointer = JSON.parse(localStorage.getItem("xyvoo-hms-active:" + slug) || "null");
  } catch (e) {
    pointer = null;
  }
  if (!pointer || !pointer.db || !window.indexedDB) {
    copyEl.textContent = "Nothing is saved on this device yet. Open the app while online and it will keep what you need here.";
    return;
  }

  openDb(pointer.db).then(function (db) {
    if (!db) {
      copyEl.textContent = "Saved data could not be opened on this device.";
      return;
    }
    Promise.all([readAll(db, "snapshots"), readAll(db, "outbox")]).then(function (res) {
      var now = Date.now();
      var snaps = res[0].filter(function (s) {
        return now - s.fetchedAt <= s.ttlMs;
      });
      var queue = res[1].filter(function (i) {
        return i && i.userId === pointer.userId && i.state !== "synced";
      });
      queue.sort(function (a, b) {
        return a.seq - b.seq;
      });

      if (snaps.length) {
        var latest = Math.max.apply(
          null,
          snaps.map(function (s) {
            return s.fetchedAt;
          }),
        );
        copyEl.textContent = "Saved copy from " + hhmm(latest) + ". Not live.";
        snaps.forEach(function (s) {
          var card = el("section", null, "card");
          card.appendChild(el("h2", (s.summary && s.summary.title) || s.key));
          card.appendChild(el("p", "Saved at " + hhmm(s.fetchedAt), "muted"));
          var lines = (s.summary && s.summary.lines) || [];
          if (lines.length) {
            var ul = el("ul");
            lines.slice(0, 30).forEach(function (line) {
              ul.appendChild(el("li", String(line)));
            });
            card.appendChild(ul);
          }
          listEl.appendChild(card);
        });
      } else {
        copyEl.textContent = "There is no saved copy of this department's screens on this device.";
      }

      if (queue.length) {
        var card = el("section", null, "card");
        card.appendChild(el("h2", "Not sent yet (" + queue.length + ")"));
        card.appendChild(el("p", "These are kept on this device and are sent when you are back online and signed in.", "muted"));
        var ul2 = el("ul");
        queue.forEach(function (i) {
          var label = (i.label || "Saved action") + (i.state === "needs-review" ? " - needs review" : i.state === "failed" ? " - could not be sent" : "");
          var li = el("li", label);
          if (i.message && (i.state === "needs-review" || i.state === "failed")) li.appendChild(el("div", i.message, "muted"));
          ul2.appendChild(li);
        });
        card.appendChild(ul2);
        queueEl.appendChild(card);
      }
      db.close();
    });
  });
})();
