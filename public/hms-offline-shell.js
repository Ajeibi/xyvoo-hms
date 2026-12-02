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
        dept: input.dept || "housekeeping",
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
        maxAgeHours: input.maxAgeHours || 24,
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


  /* ---------- Maintenance: my work orders, equipment, log a fault ---------- */
  var MT_ORDERS = "maintenance:orders";
  var MT_TARGET = { "mt-start": "in_progress", "mt-hold": "on_hold", "mt-complete": "completed" };

  // Same rule as overlayStatus in maintenance-actions.ts: waiting actions in the order they were made; closed stays closed.
  function mtStatusFor(order, queue) {
    var status = order.status;
    var unsent = false;
    queue
      .filter(function (i) {
        return i.recordKey === "mt-wo:" + order.id && (i.state === "pending" || i.state === "sending");
      })
      .sort(function (a, b) {
        return (a.createdAt || 0) - (b.createdAt || 0);
      })
      .forEach(function (i) {
        unsent = true;
        var to = MT_TARGET[i.kind];
        if (to && status !== "completed" && status !== "cancelled") status = to;
      });
    return { status: status, unsent: unsent };
  }
  function mtQueue(db, queue, input, after) {
    input.dept = "maintenance";
    enqueue(db, queue, input).then(function () {
      if (after) after();
      paint(db);
    });
  }
  function mtOrderCard(db, data, order, queue) {
    var st = mtStatusFor(order, queue);
    var row = el("div", null, "task");
    var head = el("div", null, "task-head");
    head.appendChild(el("strong", order.woNumber + " · " + order.title));
    head.appendChild(el("span", String(st.status).replace(/_/g, " "), "chip chip-off"));
    if (order.priority === "urgent" || order.priority === "high") head.appendChild(el("span", order.priority, "chip chip-off"));
    if (st.unsent) head.appendChild(el("span", "Not sent yet", "chip chip-ok"));
    row.appendChild(head);
    var where = order.roomCode ? "Room " + order.roomCode + (order.roomStatus ? " (" + String(order.roomStatus).replace(/_/g, " ") + ")" : "") : order.locationText || "No location";
    row.appendChild(el("p", where + (order.technicianName ? " · With " + order.technicianName : " · Nobody assigned"), "muted"));
    if (order.description) row.appendChild(el("p", order.description));
    if (order.holdReason) row.appendChild(el("p", "On hold: " + order.holdReason, "muted"));
    var asset = null;
    (data.assets || []).forEach(function (a) {
      if (a.id === order.assetId) asset = a;
    });
    if (asset) {
      var parts = [asset.tag + " " + asset.name, [asset.make, asset.model].filter(Boolean).join(" "), asset.serial ? "Serial " + asset.serial : "", asset.warrantyUntil ? "Warranty to " + asset.warrantyUntil : ""].filter(Boolean);
      row.appendChild(el("p", "Equipment: " + parts.join(" · "), "muted"));
    }
    (order.events || []).slice(-3).forEach(function (e) {
      if (e.body) row.appendChild(el("p", e.body + " (" + (e.actorName || "System") + ")", "muted"));
    });
    queue.forEach(function (i) {
      if (i.recordKey === "mt-wo:" + order.id && i.kind === "mt-note" && (i.state === "pending" || i.state === "sending")) {
        row.appendChild(el("p", "Your note, not sent yet: " + ((i.payload && i.payload.text) || "photo"), "muted"));
      }
    });
    var open = st.status !== "completed";
    // MX-6: a Staff login works only the orders given to its own technician.
    var canWork = data.canManage || (data.myTechnicianId && order.technicianId === data.myTechnicianId);
    var actions = el("div", null, "task-head");
    if (open && canWork && order.technicianId && st.status !== "in_progress") {
      var start = el("button", st.status === "on_hold" ? "Resume" : "Start work");
      start.type = "button";
      start.onclick = function () {
        start.disabled = true;
        mtQueue(db, queue, { kind: "mt-start", recordKey: "mt-wo:" + order.id, endpoint: "/api/hotel/maintenance/work-orders/" + order.id, payload: { action: "start" }, label: order.woNumber + ": start work" });
      };
      actions.appendChild(start);
    }
    var form = el("div");
    form.hidden = true;
    var input = el("textarea");
    input.rows = 2;
    input.setAttribute("aria-label", "Text");
    var minutes = el("input");
    minutes.setAttribute("inputmode", "numeric");
    minutes.placeholder = "Minutes spent (optional)";
    minutes.setAttribute("aria-label", "Minutes spent");
    var send = el("button", "Save");
    send.type = "button";
    var mode = "";
    function openForm(m, hint) {
      mode = m;
      send.disabled = false;
      form.hidden = false;
      input.placeholder = hint;
      minutes.hidden = m !== "complete";
      input.focus();
    }
    send.onclick = function () {
      var text = input.value.trim();
      if (!text) return;
      send.disabled = true;
      if (mode === "complete") {
        var m = minutes.value.trim() === "" ? undefined : Number(minutes.value);
        mtQueue(db, queue, {
          kind: "mt-complete",
          recordKey: "mt-wo:" + order.id,
          endpoint: "/api/hotel/maintenance/work-orders/" + order.id,
          payload: { action: "complete", resolutionNotes: text, labourMinutes: m !== undefined && isFinite(m) ? m : undefined },
          label: order.woNumber + ": mark done",
        });
      } else if (mode === "hold") {
        mtQueue(db, queue, {
          kind: "mt-hold",
          recordKey: "mt-wo:" + order.id,
          endpoint: "/api/hotel/maintenance/work-orders/" + order.id,
          payload: { action: "hold", holdReason: text },
          label: order.woNumber + ": on hold, " + text.slice(0, 40),
        });
      } else {
        mtQueue(db, queue, {
          kind: "mt-note",
          recordKey: "mt-wo:" + order.id,
          endpoint: "/api/hotel/maintenance/work-orders/" + order.id,
          payload: { action: "comment", text: text },
          label: order.woNumber + ": note, " + text.slice(0, 40),
        });
      }
    };
    form.appendChild(input);
    form.appendChild(minutes);
    form.appendChild(send);
    if (open && canWork && st.status === "in_progress") {
      var hold = el("button", "Hold");
      hold.type = "button";
      hold.onclick = function () {
        openForm("hold", "Why is it on hold?");
      };
      actions.appendChild(hold);
    }
    if (open && canWork && st.status !== "on_hold") {
      var done = el("button", "Mark done");
      done.type = "button";
      done.onclick = function () {
        openForm("complete", "What was done to fix it?");
      };
      actions.appendChild(done);
    }
    var note = el("button", "Add note");
    note.type = "button";
    note.onclick = function () {
      openForm("note", "Write a note");
    };
    actions.appendChild(note);
    row.appendChild(actions);
    row.appendChild(form);
    return row;
  }
  function mtFaultForm(db, data, queue) {
    var card = el("section", null, "card");
    card.appendChild(el("h2", "Log a new fault"));
    card.appendChild(el("p", "Saved on this device and sent when you are back online. Assigning someone, room blocks and parts need a connection.", "muted"));
    var title = el("input");
    title.placeholder = "What is wrong?";
    title.setAttribute("aria-label", "What is wrong?");
    var room = el("select");
    room.setAttribute("aria-label", "Room");
    var none = el("option", "A public area (type it below)");
    none.value = "";
    room.appendChild(none);
    (data.rooms || []).forEach(function (r) {
      var o = el("option", "Room " + r.code);
      o.value = r.id;
      room.appendChild(o);
    });
    var area = el("input");
    area.placeholder = "Area, e.g. Lobby or Pool";
    area.setAttribute("aria-label", "Area");
    var prio = el("select");
    prio.setAttribute("aria-label", "How urgent?");
    ["normal", "low", "high", "urgent"].forEach(function (p) {
      var o = el("option", p);
      o.value = p;
      prio.appendChild(o);
    });
    var msg = el("p", null, "muted");
    var btn = el("button", "Save fault");
    btn.type = "button";
    btn.onclick = function () {
      if (!title.value.trim()) {
        msg.textContent = "Say what is wrong in a few words.";
        return;
      }
      if (!room.value && !area.value.trim()) {
        msg.textContent = "Pick a room or type the area.";
        return;
      }
      btn.disabled = true;
      mtQueue(db, queue, {
        kind: "mt-new-fault",
        recordKey: "mt-fault:" + ref(),
        endpoint: "/api/hotel/maintenance/work-orders",
        payload: { title: title.value.trim(), priority: prio.value, roomUnitId: room.value || undefined, locationText: room.value ? undefined : area.value.trim(), source: "staff" },
        label: "New fault: " + title.value.trim().slice(0, 40),
      });
    };
    [title, room, area, prio, btn, msg].forEach(function (n) {
      card.appendChild(n);
    });
    return card;
  }
  function renderMaintenance(db, snap, queue) {
    var data = snap.data || {};
    var wrap = el("div");
    var card = el("section", null, "card");
    card.appendChild(el("h2", "Work orders"));
    card.appendChild(el("p", "Saved at " + hhmm(snap.fetchedAt) + ". Buttons here save your work on this device and send it when you are back online.", "muted"));
    if (!(data.orders || []).length) card.appendChild(el("p", "No open work orders in this saved copy."));
    (data.orders || []).forEach(function (o) {
      card.appendChild(mtOrderCard(db, data, o, queue));
    });
    wrap.appendChild(card);
    wrap.appendChild(mtFaultForm(db, data, queue));
    var eq = el("section", null, "card");
    eq.appendChild(el("h2", "Equipment"));
    if (!(data.assets || []).length) eq.appendChild(el("p", "No equipment in this saved copy."));
    var ul = el("ul");
    (data.assets || []).slice(0, 60).forEach(function (a) {
      var loc = a.roomCode ? "Room " + a.roomCode : a.locationText || "";
      ul.appendChild(el("li", [a.tag + " " + a.name, loc, [a.make, a.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ")));
    });
    eq.appendChild(ul);
    wrap.appendChild(eq);
    return wrap;
  }

  /* ---------- Kitchen: open tickets, mark a dish started / ready / served ---------- */
  var KT_BOARD = "kitchen:board";
  var KT_RANK = { pending: 0, preparing: 1, ready: 2, served: 3 };
  var KT_KIND = { preparing: "kitchen-preparing", ready: "kitchen-ready", served: "kitchen-served" };
  function ktStatusFor(item, queue) {
    var status = item.kitchen_status;
    var unsent = false;
    queue.forEach(function (i) {
      if (i.recordKey !== "kitchen-item:" + item.id || (i.state !== "pending" && i.state !== "sending")) return;
      unsent = true;
      var to = i.payload && i.payload.kitchenStatus;
      if (KT_RANK[to] !== undefined && KT_RANK[to] > (KT_RANK[status] === undefined ? -1 : KT_RANK[status])) status = to;
    });
    return { status: status, unsent: unsent };
  }
  function ktMove(db, queue, ticket, item, move) {
    var verb = move === "preparing" ? "started" : move;
    enqueue(db, queue, {
      dept: "kitchen",
      kind: KT_KIND[move],
      recordKey: "kitchen-item:" + item.id,
      endpoint: "/api/hotel/fb/order-items/" + item.id,
      payload: { kitchenStatus: move },
      label: "#" + ticket.order_number + " " + item.name + ": " + verb,
    }).then(function () {
      paint(db);
    });
  }
  function renderKitchen(db, snap, queue) {
    var data = snap.data || {};
    var wrap = el("section", null, "card");
    wrap.appendChild(el("h2", "Kitchen tickets"));
    wrap.appendChild(el("p", "Saved at " + hhmm(snap.fetchedAt) + ". Waiting for connection: new orders from the till and other devices cannot arrive, so this list may be missing tickets. Buttons here save your work on this device and send it when you are back online.", "muted"));
    var shown = 0;
    (data.tickets || []).forEach(function (t) {
      var items = [];
      (t.items || []).forEach(function (it) {
        var st = ktStatusFor(it, queue);
        if (st.status !== "served") items.push({ it: it, st: st });
      });
      if (!items.length) return;
      shown++;
      var row = el("div", null, "task");
      var head = el("div", null, "task-head");
      head.appendChild(el("strong", "#" + t.order_number + " · " + t.table_label));
      if (t.rush) head.appendChild(el("span", "Rush", "chip chip-off"));
      row.appendChild(head);
      items.forEach(function (x) {
        var line = el("div", null, "task-head");
        line.appendChild(el("span", x.it.quantity + "× " + x.it.name + (x.it.notes ? " (" + x.it.notes + ")" : "")));
        line.appendChild(el("span", x.st.status, "chip chip-off"));
        if (x.st.unsent) line.appendChild(el("span", "Not sent yet", "chip chip-ok"));
        [["preparing", "Preparing", x.st.status === "pending"], ["ready", "Ready", x.st.status === "pending" || x.st.status === "preparing"], ["served", "Served", x.st.status === "ready"]].forEach(function (m) {
          if (!m[2]) return;
          var b = el("button", m[1]);
          b.type = "button";
          b.onclick = function () {
            b.disabled = true;
            ktMove(db, queue, t, x.it, m[0]);
          };
          line.appendChild(b);
        });
        row.appendChild(line);
      });
      wrap.appendChild(row);
    });
    if (!shown) wrap.appendChild(el("p", "No tickets in this saved copy. There may be new orders you cannot see until the connection is back."));
    return wrap;
  }

  /* ---------- Reception: look-ups on the saved copy, log requests and notes. Everything else stays switched off. ---------- */
  var RC_DESK = "reception:desk";
  var RC_ONLINE_ONLY = [
    ["Check in", "Needs a connection. Two desks offline could give the same room to two guests."],
    ["Check out", "Needs a connection. It closes the bill, and the balance on this device may be out of date."],
    ["Assign or move room", "Needs a connection. The room may have been taken or blocked since this copy was saved."],
    ["Folio charges", "Needs a connection. The bill may have changed since this copy was saved."],
    ["Payments and refunds", "Needs a connection. Money is only recorded against the live bill."],
    ["Reservation changes", "Needs a connection. Dates, rates and cancellations must be checked against live availability."],
  ];
  var RC_DEPTS = [
    ["front_desk", "Front desk"],
    ["housekeeping", "Housekeeping"],
    ["maintenance", "Maintenance"],
    ["laundry", "Laundry"],
    ["concierge", "Concierge"],
    ["food_beverage", "Food & beverage"],
    ["security", "Security"],
  ];
  var rcState = { tab: "inHouse", query: "", open: null };
  function rcDigits(s) {
    return String(s || "").replace(/\D+/g, "");
  }
  function rcMatches(text, phone, q) {
    var n = q.toLowerCase().replace(/\s+/g, " ").trim();
    if (!n) return true;
    if (text.toLowerCase().indexOf(n) >= 0) return true;
    var d = rcDigits(n).replace(/^0+/, "");
    return d.length >= 3 && rcDigits(phone).indexOf(d) >= 0;
  }
  function rcDate(iso) {
    return new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });
  }
  function rcOwed(stay, currency) {
    if (stay.balanceOwed === null || stay.balanceOwed === undefined) return "Nothing billed yet";
    if (stay.balanceOwed <= 0) return "Nothing owed";
    try {
      return new Intl.NumberFormat("en-NG", { style: "currency", currency: currency, maximumFractionDigits: 2 }).format(stay.balanceOwed) + " owed";
    } catch (e) {
      return stay.balanceOwed.toFixed(2) + " " + currency + " owed";
    }
  }
  function rcDisabled(label, reason) {
    var b = el("button", label);
    b.type = "button";
    b.disabled = true;
    b.title = reason;
    b.setAttribute("aria-label", label + ". " + reason);
    return b;
  }
  function rcForm(db, queue, mode, target) {
    var form = el("div", null, "task");
    var dept = el("select");
    dept.setAttribute("aria-label", "Send to");
    RC_DEPTS.forEach(function (d) {
      var o = el("option", d[1]);
      o.value = d[0];
      dept.appendChild(o);
    });
    dept.value = mode === "housekeeping" ? "housekeeping" : "front_desk";
    var text = el("input");
    text.maxLength = mode === "note" ? 2000 : 120;
    text.placeholder = mode === "note" ? "Write the note" : "What was asked for, e.g. Extra towels";
    text.setAttribute("aria-label", mode === "note" ? "Note" : "What was asked for");
    var details = el("input");
    details.maxLength = 500;
    details.placeholder = "Details (optional)";
    details.setAttribute("aria-label", "Details");
    var msg = el("p", null, "muted");
    var save = el("button", "Save on this device");
    save.type = "button";
    save.onclick = function () {
      var value = text.value.trim();
      if (!value) {
        msg.textContent = mode === "note" ? "Write the note first." : "Say what was asked for.";
        return;
      }
      save.disabled = true;
      var input;
      if (mode === "note" && target.room) {
        input = { dept: "reception", maxAgeHours: 12, kind: "rc-room-note", recordKey: "rc-room:" + target.room.id, endpoint: "/api/hotel/frontdesk/rooms/" + target.room.id + "/notes", payload: { body: value }, label: "Note on room " + target.room.code + ": " + value.slice(0, 40) };
      } else if (mode === "note") {
        input = { dept: "reception", maxAgeHours: 12, kind: "rc-guest-note", recordKey: "rc-guest:" + target.stay.guestId, endpoint: "/api/hotel/guests/" + target.stay.guestId + "/notes", payload: { note: value }, label: "Note on " + target.stay.guestName + ": " + value.slice(0, 40) };
      } else {
        var d = dept.value;
        input = {
          dept: "reception",
          maxAgeHours: 12,
          kind: "rc-guest-request",
          recordKey: "rc-stay:" + target.stay.reservationId,
          endpoint: "/api/hotel/frontdesk/guest-requests",
          payload: { reservationId: target.stay.reservationId, department: d, serviceCategory: d === "front_desk" ? "concierge" : d, requestType: value, details: details.value.trim() || undefined },
          label: (d === "housekeeping" ? "Housekeeping request" : "Guest request") + (target.stay.roomCode ? ", room " + target.stay.roomCode : "") + ": " + value.slice(0, 40),
        };
      }
      enqueue(db, queue, input).then(function () {
        rcState.open = null;
        paint(db);
      });
    };
    if (mode === "request" || mode === "housekeeping") form.appendChild(dept);
    form.appendChild(text);
    if (mode !== "note") form.appendChild(details);
    form.appendChild(save);
    form.appendChild(msg);
    return form;
  }
  function renderReception(db, snap, queue) {
    var data = snap.data || {};
    var currency = data.currency || "NGN";
    var wrap = el("div");
    var card = el("section", null, "card");
    card.appendChild(el("h2", "Reception desk"));
    card.appendChild(el("p", "Saved copy from " + hhmm(snap.fetchedAt) + ". Not live. Balances may have changed. Requests and notes you save here are sent when you are back online.", "muted"));
    var search = el("input");
    search.type = "search";
    search.value = rcState.query;
    search.placeholder = "Search name, room, phone or booking code";
    search.setAttribute("aria-label", "Search the saved copy");
    var tabs = el("div", null, "task-head");
    [["arrivals", "Arrivals"], ["departures", "Departures"], ["inHouse", "In house"], ["rooms", "Rooms"]].forEach(function (t) {
      var b = el("button", t[1] + " (" + (data[t[0]] || []).length + ")");
      b.type = "button";
      b.setAttribute("aria-pressed", rcState.tab === t[0] ? "true" : "false");
      if (rcState.tab === t[0]) b.className = "chip chip-ok";
      b.onclick = function () {
        rcState.tab = t[0];
        rcState.open = null;
        paint(db);
      };
      tabs.appendChild(b);
    });
    var list = el("div");
    function fill() {
      list.textContent = "";
      var rows = (data[rcState.tab] || []).filter(function (r) {
        return rcState.tab === "rooms" ? rcMatches([r.code, r.typeName, r.status, r.occupant].join(" "), "", rcState.query) : rcMatches([r.guestName, r.roomCode, r.confirmationCode].join(" "), r.phone, rcState.query);
      });
      if (!rows.length) list.appendChild(el("p", "Nothing matches in this saved copy.", "muted"));
      rows.forEach(function (r) {
        var row = el("div", null, "task");
        var head = el("div", null, "task-head");
        if (rcState.tab === "rooms") {
          head.appendChild(el("strong", "Room " + r.code));
          head.appendChild(el("span", r.status, "chip chip-off"));
          row.appendChild(head);
          row.appendChild(el("p", r.typeName + " · Floor " + r.floor + (r.occupant ? " · " + r.occupant : ""), "muted"));
          var key = "room:" + r.id;
          var actions = el("div", null, "task-head");
          var noteBtn = el("button", "Add room note");
          noteBtn.type = "button";
          noteBtn.onclick = function () {
            rcState.open = rcState.open === key ? null : key;
            paint(db);
          };
          actions.appendChild(noteBtn);
          actions.appendChild(rcDisabled("Assign or move room", RC_ONLINE_ONLY[2][1]));
          row.appendChild(actions);
          row.appendChild(el("p", RC_ONLINE_ONLY[2][1], "muted"));
          if (rcState.open === key) row.appendChild(rcForm(db, queue, "note", { room: r }));
        } else {
          head.appendChild(el("strong", r.guestName));
          if (r.isVip) head.appendChild(el("span", "VIP", "chip chip-off"));
          row.appendChild(head);
          row.appendChild(el("p", (r.roomCode ? "Room " + r.roomCode : "No room yet") + (r.roomType ? " · " + r.roomType : "") + " · " + rcDate(r.arrivalAt) + " to " + rcDate(r.departureAt) + " · " + r.confirmationCode, "muted"));
          row.appendChild(el("p", (r.phone ? "Phone " + r.phone + " · " : "") + rcOwed(r, currency) + " as of " + hhmm(snap.fetchedAt) + " (saved copy, may have changed)", "muted"));
          var acts = el("div", null, "task-head");
          [["request", "Log request"], ["housekeeping", "Housekeeping request"]].concat(r.guestId ? [["note", "Add note"]] : []).forEach(function (m) {
            var k = m[0] + ":" + r.reservationId;
            var b2 = el("button", m[1]);
            b2.type = "button";
            b2.onclick = function () {
              rcState.open = rcState.open === k ? null : k;
              paint(db);
            };
            acts.appendChild(b2);
          });
          var online = rcState.tab === "arrivals" ? RC_ONLINE_ONLY[0] : RC_ONLINE_ONLY[1];
          acts.appendChild(rcDisabled(online[0], online[1]));
          row.appendChild(acts);
          row.appendChild(el("p", online[0] + ": " + online[1], "muted"));
          ["request", "housekeeping", "note"].forEach(function (m) {
            if (rcState.open === m + ":" + r.reservationId) row.appendChild(rcForm(db, queue, m, { stay: r }));
          });
        }
        list.appendChild(row);
      });
    }
    search.oninput = function () {
      rcState.query = search.value;
      fill();
    };
    fill();
    card.appendChild(search);
    card.appendChild(tabs);
    card.appendChild(list);
    wrap.appendChild(card);
    var off = el("section", null, "card");
    off.appendChild(el("h2", "Only with a connection"));
    RC_ONLINE_ONLY.forEach(function (a) {
      var line = el("div", null, "task-head");
      line.appendChild(rcDisabled(a[0], a[1]));
      line.appendChild(el("span", a[1], "muted"));
      off.appendChild(line);
    });
    wrap.appendChild(off);
    return wrap;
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
          if (s.key === MT_ORDERS && s.data && s.data.orders) {
            listEl.appendChild(renderMaintenance(db, s, queue));
            return;
          }
          if (s.key === RC_DESK && s.data && s.data.inHouse) {
            listEl.appendChild(renderReception(db, s, queue));
            return;
          }
          if (s.key === KT_BOARD && s.data && s.data.tickets) {
            listEl.appendChild(renderKitchen(db, s, queue));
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
