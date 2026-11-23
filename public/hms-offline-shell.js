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

  var HK_TASKS = "housekeeping:my-tasks";
  var NEXT = { dirty: ["Start cleaning", "cleaning_in_progress"], cleaning_in_progress: ["Mark cleaned", "cleaned"] };
  var RANK = { dirty: 0, cleaning_in_progress: 1, cleaned: 2 };

  function ref() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "hk-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }
  function readOne(db, store, key) {
    return new Promise(function (resolve) {
      try {
        var r = db.transaction(store).objectStore(store).get(key);
        r.onsuccess = function () {
          resolve(r.result);
        };
        r.onerror = function () {
          resolve(undefined);
        };
      } catch (e) {
        resolve(undefined);
      }
    });
  }
  /* Saves one action in the outbox in the same shape the app writes (see outbox-core createItem). The app sends it when it is open and online. */
  function enqueue(db, items, input) {
    return readOne(db, "meta", "offsetMs").then(function (row) {
      var seq =
        items.reduce(function (m, i) {
          return Math.max(m, i.seq || 0);
        }, 0) + 1;
      var item = {
        format: 1,
        clientRef: ref(),
        userId: pointer.userId,
        slug: slug,
        dept: "housekeeping",
        kind: input.kind,
        recordKey: input.recordKey,
        endpoint: input.endpoint,
        payload: input.payload,
        label: input.label,
        createdAt: Date.now(),
        createdOffsetMs: row && typeof row.value === "number" ? row.value : null,
        seq: seq,
        state: "pending",
        attempts: 0,
        message: null,
        nextAttemptAt: 0,
        syncedAt: null,
        maxAgeHours: 24,
      };
      return new Promise(function (resolve) {
        var tx = db.transaction("outbox", "readwrite");
        tx.objectStore("outbox").put(item);
        tx.oncomplete = function () {
          resolve(true);
        };
        tx.onerror = function () {
          resolve(false);
        };
      });
    });
  }
  function statusFor(task, queue) {
    var status = task.status;
    var unsent = false;
    queue.forEach(function (i) {
      if (i.recordKey !== "hk-task:" + task.id || (i.state !== "pending" && i.state !== "sending")) return;
      var to = i.payload && i.payload.status;
      if (RANK[to] !== undefined && RANK[to] > (RANK[status] === undefined ? -1 : RANK[status])) status = to;
      unsent = true;
    });
    return { status: status, unsent: unsent };
  }
  function doneRequestIds(queue) {
    var out = {};
    queue.forEach(function (i) {
      if (i.kind === "hk-guest-request-done" && (i.state === "pending" || i.state === "sending")) out[String(i.recordKey).replace("hk-request:", "")] = true;
    });
    return out;
  }
  function renderHousekeeping(db, snap, queue) {
    var data = snap.data || {};
    var tasks = data.tasks || [];
    var card = el("section", null, "card");
    card.appendChild(el("h2", "My tasks"));
    card.appendChild(el("p", "Saved at " + hhmm(snap.fetchedAt) + ". Buttons here save your work on this device and send it when you are back online.", "muted"));
    if (!tasks.length) card.appendChild(el("p", "No open housekeeping tasks in this saved copy."));
    var doneReq = doneRequestIds(queue);
    tasks.forEach(function (t) {
      var st = statusFor(t, queue);
      var row = el("div", null, "task");
      var head = el("div", null, "task-head");
      head.appendChild(el("strong", "Room " + t.roomCode));
      head.appendChild(el("span", String(st.status).replace(/_/g, " "), "chip chip-off"));
      if (st.unsent) head.appendChild(el("span", "Not sent yet", "chip chip-ok"));
      row.appendChild(head);
      row.appendChild(el("p", String(t.taskType || "").replace(/_/g, " "), "muted"));
      var next = NEXT[st.status];
      var reqs = (data.guestRequestsByTask && data.guestRequestsByTask[t.id]) || [];
      reqs.forEach(function (r) {
        if (doneReq[r.id]) return;
        var line = el("p", "Guest asked: " + r.requestType + (r.details ? " - " + r.details : ""), "muted");
        var b = el("button", "Mark done", "small");
        b.type = "button";
        b.onclick = function () {
          b.disabled = true;
          enqueue(db, queue, {
            kind: "hk-guest-request-done",
            recordKey: "hk-request:" + r.id,
            endpoint: "/api/hotel/housekeeping/guest-requests/" + r.id + "/complete",
            payload: {},
            label: "Guest request done: " + r.requestType,
          }).then(function () {
            paint(db);
          });
        };
        line.appendChild(b);
        row.appendChild(line);
      });
      if (next) {
        var btn = el("button", next[0]);
        btn.type = "button";
        btn.onclick = function () {
          btn.disabled = true;
          var pars = (data.parsByTask && data.parsByTask[t.id]) || [];
          var input =
            next[1] === "cleaned" && pars.length
              ? {
                  kind: "hk-task-complete",
                  recordKey: "hk-task:" + t.id,
                  endpoint: "/api/hotel/housekeeping/tasks/" + t.id + "/complete",
                  payload: {
                    status: "cleaned",
                    lines: pars
                      .filter(function (p) {
                        return p.parQty > 0;
                      })
                      .map(function (p) {
                        return { itemId: p.itemId, qty: p.parQty };
                      }),
                    missingLines: [],
                  },
                  label: "Room " + t.roomCode + ": mark cleaned",
                }
              : {
                  kind: "hk-task-advance",
                  recordKey: "hk-task:" + t.id,
                  endpoint: "/api/hotel/housekeeping/tasks/" + t.id,
                  payload: { status: next[1] },
                  label: "Room " + t.roomCode + ": " + (next[1] === "cleaned" ? "mark cleaned" : "start cleaning"),
                };
          enqueue(db, queue, input).then(function () {
            paint(db);
          });
        };
        row.appendChild(btn);
      } else if (st.status === "cleaned") {
        row.appendChild(el("p", "Cleaned. Waiting for inspection.", "muted"));
      }
      card.appendChild(row);
    });
    return card;
  }

  function paint(db) {
    Promise.all([readAll(db, "snapshots"), readAll(db, "outbox")]).then(function (res) {
      listEl.textContent = "";
      queueEl.textContent = "";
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
          if (s.key === HK_TASKS && s.data && s.data.tasks) {
            listEl.appendChild(renderHousekeeping(db, s, queue));
            return;
          }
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
    });
  }

  openDb(pointer.db).then(function (db) {
    if (!db) {
      copyEl.textContent = "Saved data could not be opened on this device.";
      return;
    }
    paint(db);
  });
})();
