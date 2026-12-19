// The player and region editor share source coordinates. Their display scale never enters the address.

import { fmt as boxNum } from "@ath/engine/address/address.ts";
import { shortTime } from "./catalog.js";
import { $, $$, btn, numeric, svg, toast } from "./ui.js";

export const timeString = (n) => Number(Math.max(0, n).toFixed(6)).toString();
export function timeInput(value) {
  const bits = String(value).trim().split(":");
  if (bits.length > 3 || bits.some((s, i) => !(i === bits.length - 1 ? /^\d*\.?\d+$/ : /^\d+$/).test(s) || (i > 0 && Number(s) >= 60)))
    return NaN;
  return bits.reduce((n, v) => n * 60 + Number(v), 0);
}
export function setWindow(c, a, b) {
  if (!(Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b <= c.duration + 1e-6 && b > a))
    throw Error("Use a positive interval inside the selected track.");
  c.time = [a, Math.min(c.duration, b)];
  c.explicit = true;
}
export function validBox(values) {
  const b = values.map((n) => Number(boxNum(Number(n))));
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x) || x < 0) || !b[2] || !b[3] || b[0] + b[2] > 1.00001 || b[1] + b[3] > 1.00001)
    throw Error("Use a positive box inside the frame. All coordinates run from 0 to 1.");
  return b;
}
export function drawBox(c) {
  const box = $("#box");
  if (!box) return;
  box.hidden = !c.box;
  if (c.box) {
    const [x, y, w, h] = c.box;
    Object.assign(box.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });
    const dims = c.dimensions;
    box.querySelector("b").textContent = dims
      ? `${Math.round(w * dims[0])} × ${Math.round(h * dims[1])}`
      : `${Math.round(w * 100)}% × ${Math.round(h * 100)}%`;
    box.classList.toggle("bottom", y < 0.07);
  }
  const editor = $("#spatial");
  if (editor) {
    editor.classList.toggle("drawing", !!(c.drawing || c.box));
    editor.classList.toggle("editing", !!c.drawing);
  }
}
export const overlay = () =>
  '<div id="spatial" aria-label="Drag across the frame to select a region"><div id="box" hidden><b></b><i></i><i></i><i></i><i></i></div></div>';
export function bindSurface(c, ratio, changed) {
  const surface = $("#surface"),
    area = $("#stageArea"),
    spatial = $("#spatial");
  if (!surface || !area) return;
  c.observer?.disconnect();
  function fit() {
    const rect = area.getBoundingClientRect(),
      w = rect.width,
      h = rect.height;
    const width = Math.max(1, Math.min(w, h * (ratio || 1))) * (c.zoom || 1);
    surface.style.width = `${width}px`;
    surface.style.height = `${width / (ratio || 1)}px`;
    surface.parentElement.classList.toggle("zoomed", c.zoom > 1);
  }
  c.fit = fit;
  c.observer = new ResizeObserver(fit);
  c.observer.observe(area);
  fit();
  drawBox(c);
  if (!spatial) return;
  let drag;
  function place(ev) {
    const b = surface.getBoundingClientRect();
    return [numeric((ev.clientX - b.left) / b.width, 0, 1), numeric((ev.clientY - b.top) / b.height, 0, 1)];
  }
  spatial.onpointerdown = (ev) => {
    if (ev.button !== 0 || (!c.drawing && !c.box)) return;
    ev.preventDefault();
    const [x, y] = place(ev);
    const handle = ev.target.closest("#box i"),
      corner = handle ? [...handle.parentNode.querySelectorAll("i")].indexOf(handle) : -1;
    drag = { x, y, start: c.box, move: !!ev.target.closest("#box") && c.box && !c.drawing };
    if (corner !== -1 && !c.drawing && c.box) {
      const [a, b, w, h] = c.box;
      drag = { x: corner === 0 || corner === 3 ? a + w : a, y: corner < 2 ? b + h : b, start: c.box };
    }
    if (ev.isTrusted) spatial.setPointerCapture?.(ev.pointerId);
  };
  spatial.onpointermove = (ev) => {
    if (!drag) return;
    const [x, y] = place(ev);
    if (drag.move) {
      const [a, b, w, h] = drag.start;
      c.box = validBox([numeric(a + x - drag.x, 0, 1 - w), numeric(b + y - drag.y, 0, 1 - h), w, h]);
    } else {
      const x1 = Number(boxNum(Math.min(x, drag.x))),
        x2 = Number(boxNum(Math.max(x, drag.x)));
      const y1 = Number(boxNum(Math.min(y, drag.y))),
        y2 = Number(boxNum(Math.max(y, drag.y)));
      if (x2 - x1 < 0.0001 || y2 - y1 < 0.0001) return;
      c.box = validBox([x1, y1, x2 - x1, y2 - y1]);
    }
    drawBox(c);
    changed("drag");
  };
  spatial.onpointerup = () => {
    if (!drag) return;
    drag = null;
    c.drawing = false;
    drawBox(c);
    changed("finish");
  };
  spatial.onpointercancel = () => {
    if (drag) c.box = drag.start;
    drag = null;
    drawBox(c);
    changed("finish");
  };
}
function tickLabels(d) {
  const segments = 5;
  return Array.from(
    { length: segments + 1 },
    (_, i) =>
      '<span style="left:' +
      (i * 100) / segments +
      '%">' +
      (d >= 10 ? shortTime((d * i) / segments) : `${timeString((d * i) / segments).slice(0, 5)}s`) +
      "</span>",
  ).join("");
}
function peaks(data) {
  if (!data?.length) return '<span class="silence">Time selection</span>';
  let d = "";
  for (let x = 0; x < data.length; x++) {
    const height = Math.max(1, Math.round((data[x] / 255) * 24));
    d += `M${x} ${25 - height}v${height * 2}`;
  }
  return (
    '<svg class="waveform" preserveAspectRatio="none" viewBox="0 0 ' +
    data.length +
    ' 50"><path d="' +
    d +
    '" fill="none" stroke="currentColor" stroke-width=".72"/></svg>'
  );
}
export function mediaMarkup(c, data, src, poster, audio) {
  const d = c.duration;
  const visual = audio
    ? `<div class="audioMark">${svg("audio", 42)}<span>Audio</span></div>`
    : (src ? `<video playsinline preload="metadata" id="player" src="${src}"></video>` : "") +
      (poster
        ? `<img alt="Video poster" id="still" draggable="false" src="${poster}">`
        : src
          ? ""
          : '<span class="screenNote">Video track</span>');
  const time = d > 0;
  const frames = !audio && data.wholeFrames && data.strip && data.frames?.length;
  const fallback = frames || (c.r.online && !audio) ? '<div id="offlineFrame" hidden></div><span id="sampleTime" hidden></span>' : "";
  return (
    '<div class="playerView"><div class="playerCard">' +
    '<div id="stageArea" class="movieArea"><div class="stageCenter"><div id="surface">' +
    visual +
    fallback +
    (audio ? "" : overlay()) +
    "</div></div>" +
    (audio && src ? `<audio preload="metadata" id="player" src="${src}"></audio>` : "") +
    (src
      ? btn("play", "play", "Play", 'id="coverPlay"', "", "heroPlay", 25)
      : `<button class="loadMovie" data-do="connect">${svg("drive", 16)} Connect to play</button>`) +
    '<div id="mediaFailure" hidden></div></div>' +
    '<div class="transport">' +
    btn("play", "play", "Play or pause (space)", `id="togglePlay"${!src ? " disabled" : ""}`, "", "icon", 19) +
    '<span class="clock"><span id="clock">00:00</span><i>/</i><span id="duration">' +
    (time ? shortTime(d) : "—") +
    "</span></span>" +
    '<span class="spacer"></span>' +
    btn("loop", "loop", "Loop selection", `id="loop"${time && src ? "" : " disabled"}`) +
    (audio ? "" : btn("draw", "region", "Select a frame region", 'id="regionBtn"')) +
    btn("mute", "sound", "Mute or unmute", `id="volume"${!src ? " disabled" : ""}`) +
    btn("expand", "focus", "Expand preview (F)", 'id="expand"') +
    "</div></div>" +
    '<div id="timing">' +
    (time ? timeline(c, data) : "") +
    "</div></div>"
  );
}
export function timeline(c, data) {
  const hasStrip = data.strip && data.frames?.length;
  return (
    '<div class="timestrip">' +
    '<div class="barlabel"><strong>Timeline</strong><span id="interval"></span><span class="spacer"></span>' +
    btn("mark-in", null, "Set start at playhead (I)", "", "<b>[</b> In", "tiny") +
    btn("mark-out", null, "Set end at playhead (O)", "", "Out <b>]</b>", "tiny") +
    btn("reset-time", "reset", "Reset time range", "", "", "icon", 15) +
    "</div>" +
    '<div id="timeline" tabindex="0" role="slider" aria-label="Playhead" aria-valuemin="0" aria-valuemax="' +
    c.duration +
    '" aria-valuenow="0">' +
    '<div class="scrubHint" hidden><span></span><b></b></div>' +
    '<div class="ticks">' +
    tickLabels(c.duration) +
    '</div><div id="rails">' +
    (hasStrip
      ? '<img draggable="false" ' +
        (data.wholeFrames ? 'id="filmSource" hidden' : 'class="frames"') +
        ' alt="Filmstrip sampled from source" src="data:image/' +
        (data.stripType === "jpeg" ? "jpeg" : "webp") +
        ";base64," +
        data.strip +
        '">' +
        (data.wholeFrames ? '<canvas class="frames" aria-label="Filmstrip of source frames"></canvas>' : "")
      : "") +
    '<div class="wave">' +
    peaks(data.peaks) +
    "</div>" +
    '<div class="shade low"></div><div class="shade high"></div><div id="band"><button data-end="0" class="edge" aria-label="Start of selection" title="Drag in point"></button><button data-end="1" class="edge" aria-label="End of selection" title="Drag out point"></button></div><div id="head"></div></div></div></div>'
  );
}
export function mediaPaint(c) {
  if (!c.duration || !c.time) return;
  const d = c.duration,
    p = (x) => `${numeric((100 * x) / d, 0, 100)}%`;
  const bar = $("#timeline");
  if (!bar) return;
  if (Number(bar.getAttribute("aria-valuemax")) !== d) {
    bar.setAttribute("aria-valuemax", String(d));
    $(".ticks", bar).innerHTML = tickLabels(d);
    $("#duration").textContent = shortTime(d);
  }
  bar.style.setProperty("--a", p(c.time[0]));
  bar.style.setProperty("--b", p(c.time[1]));
  bar.style.setProperty("--play", p(c.now || 0));
  bar.setAttribute("aria-valuenow", timeString(c.now || 0));
  $("#clock").textContent = shortTime(c.now || 0);
  $("#interval").textContent = `${shortTime(c.time[0], true)} – ${shortTime(c.time[1], true)}`;
}
function closestFrame(samples, t) {
  return samples.reduce((best, x, i) => (Math.abs(x - t) < Math.abs(samples[best] - t) ? i : best), 0);
}
function showSample(c, seek) {
  const time = $("#sampleTime"),
    sample = $("#offlineFrame"),
    frames = c.sample.frames;
  if (!sample || !time || !frames?.length) return;
  const initial = c.sample.posterAt,
    t = c.now || 0,
    j = closestFrame(frames, t);
  const use = (seek || t > 0) && Math.abs(t - frames[j]) < Math.abs(t - initial);
  const stamp = use ? frames[j] : initial;
  if (use) {
    if (!sample.style.backgroundImage) {
      sample.style.backgroundImage = `url("${$("#filmSource").src}")`;
      sample.style.backgroundSize = `${frames.length * 100}% 100%`;
    }
    sample.style.backgroundPosition = `${frames.length > 1 ? (100 * j) / (frames.length - 1) : 0}% 50%`;
  }
  sample.hidden = !use;
  time.textContent = `Sample at ${shortTime(stamp, true)}`;
  time.hidden = false;
}
export function seek(c, t) {
  const play = $("#player");
  c.now = numeric(t, 0, c.duration || 0);
  if (play && !play.error && Number.isFinite(play.duration)) play.currentTime = numeric(c.now, 0, play.duration);
  if (!play || play.error) showSample(c, true);
  mediaPaint(c);
}
export function pausePlayer() {
  const play = $("#player");
  if (play) {
    play.pause();
    play.removeAttribute("src");
    play.load?.();
  }
}
export async function playback(c) {
  const play = $("#player");
  if (!play) return;
  if (!play.paused) {
    play.pause();
    return;
  }
  const t = c.time;
  if (t && (c.now < t[0] || c.now >= t[1] - 0.02)) seek(c, t[0]);
  try {
    await play.play();
  } catch (error) {
    if (error.name !== "AbortError") toast("This browser could not decode the stream. You can still copy its address.", true);
  }
}
export function bindTimeline(c, changed) {
  const line = $("#timeline");
  if (!line) return;
  const rails = $("#rails");
  const pointerTime = (ev) => {
    const rect = rails.getBoundingClientRect();
    return numeric(Number((((ev.clientX - rect.left) / rect.width) * c.duration).toFixed(3)), 0, c.duration);
  };
  const epsilon = Math.min(c.duration / 100, 0.001);
  const tip = $(".scrubHint", line),
    poster = $("#filmSource", line) || $(".frames", line),
    samples = c.sample.frames;
  const canvas = $("canvas.frames", line);
  if (canvas && poster) {
    const render = () => {
      if (!poster.naturalWidth || !canvas.isConnected || !canvas.clientWidth) return;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      const { width: w, height: h } = canvas;
      const i = poster.naturalWidth / samples.length,
        j = poster.naturalHeight,
        cell = w / samples.length,
        scale = Math.max(cell / i, h / j);
      const ctx = canvas.getContext("2d"),
        sw = cell / scale,
        sh = h / scale;
      for (let k = 0; k < samples.length; k++) {
        ctx.drawImage(poster, k * i + (i - sw) / 2, (j - sh) / 2, sw, sh, Math.floor(k * cell), 0, Math.ceil(cell), h);
      }
    };
    poster.onload = render;
    render();
    c.stripObserver?.disconnect();
    c.stripObserver = new ResizeObserver(render);
    c.stripObserver.observe(canvas);
  }
  if (poster) {
    const sprite = $("span", tip);
    if (c.sample.wholeFrames) {
      const ratio = c.sample.ratio || 1;
      sprite.style.width = `${Math.min(156, Math.max(82, Math.round(108 * ratio)))}px`;
      sprite.style.height = `${Math.min(154, Math.round(parseFloat(sprite.style.width) / ratio))}px`;
    }
    sprite.style.backgroundImage = `url("${poster.src}")`;
    sprite.style.backgroundSize = `${samples.length * 100}% 100%`;
  } else $("span", tip).hidden = true;
  let drag = null;
  function hint(ev) {
    if (ev.pointerType === "touch" && !drag) return;
    const rect = rails.getBoundingClientRect(),
      t = pointerTime(ev);
    tip.hidden = false;
    const pad = tip.offsetWidth / 2;
    tip.style.left = `${2 + numeric(ev.clientX - rect.left, pad, rect.width - pad)}px`;
    const b = $("b", tip);
    if (poster) {
      const j = closestFrame(samples, t);
      $("span", tip).style.backgroundPosition = `${samples.length > 1 ? (100 * j) / (samples.length - 1) : 0}% 50%`;
      b.textContent = `Sample ${shortTime(samples[j], true)}`;
    } else b.textContent = shortTime(t, true);
  }
  function move(ev) {
    hint(ev);
    if (!drag) return;
    const t = pointerTime(ev);
    if (drag.which === 0 || drag.which === 1) {
      const j = drag.which;
      c.time[j] = j ? Math.max(t, c.time[0] + epsilon) : Math.min(t, c.time[1] - epsilon);
      c.time[j] = numeric(+c.time[j].toFixed(6), 0, c.duration);
      c.explicit = true;
      seek(c, c.time[j]);
      changed("drag");
    } else if (drag.which === 2) {
      if (Math.abs(t - drag.start) > epsilon) {
        c.time = [Math.min(t, drag.start), Math.max(t, drag.start)];
        c.explicit = true;
        seek(c, t);
        changed("drag");
      }
    } else seek(c, t);
  }
  line.onpointerdown = (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    $("#player")?.pause();
    const b = ev.target.closest("[data-end]");
    drag = { which: b ? Number(b.dataset.end) : ev.shiftKey ? 2 : 3, start: pointerTime(ev) };
    if (ev.isTrusted) line.setPointerCapture?.(ev.pointerId);
    move(ev);
  };
  line.onpointermove = move;
  line.onpointerleave = () => {
    if (!drag) tip.hidden = true;
  };
  line.onpointerup = line.onpointercancel = () => {
    tip.hidden = true;
    if (drag && drag.which !== 3) {
      if (drag.which === 2) seek(c, c.time[0]);
      changed("finish");
    }
    drag = null;
  };
  line.onkeydown = (ev) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const n = ev.key === "Home" ? 0 : ev.key === "End" ? c.duration : null;
    const b = ev.target.closest("[data-end]"),
      j = b ? +b.dataset.end : -1;
    const delta = (ev.key === "ArrowLeft" ? -1 : 1) * (ev.shiftKey ? 1 : 0.1);
    if (j >= 0) {
      const val = numeric(n ?? c.time[j] + delta, j === 0 ? 0 : c.time[0] + epsilon, j === 0 ? c.time[1] - epsilon : c.duration);
      c.time[j] = numeric(+val.toFixed(6), 0, c.duration);
      c.explicit = true;
      seek(c, c.time[j]);
      changed("finish");
    } else seek(c, n ?? c.now + delta);
  };
  mediaPaint(c);
}
export function bindPlayer(c, data, changed) {
  const player = $("#player");
  bindTimeline(c, changed);
  if (!player) {
    showSample(c, false);
    return;
  }
  player.muted = c.muted || false;
  const draw = () => {
    if (!player.isConnected) return;
    if (c.duration) {
      c.now = player.currentTime;
      if (!player.paused && c.time && c.now >= c.time[1] - 0.002) {
        if (c.loop) seek(c, c.time[0]);
        else {
          player.pause();
          seek(c, c.time[1]);
        }
      }
      mediaPaint(c);
    }
  };
  player.ontimeupdate = draw;
  function frame() {
    if (!player.isConnected || player.paused) return;
    draw();
    if (!player.paused) requestAnimationFrame(frame);
  }
  const reveal = () => {
    if (player.isConnected && $("#still")) $("#still").hidden = true;
  };
  player.onplaying = reveal;
  player.onseeked = () => {
    if (!player.isConnected) return;
    reveal();
    $("#coverPlay").hidden = true;
    draw();
  };
  player.onplay = () => {
    if (!player.isConnected) return;
    reveal();
    $("#coverPlay").hidden = true;
    $("#togglePlay").innerHTML = svg("pause", 19);
    requestAnimationFrame(frame);
  };
  player.onpause = () => {
    if (!player.isConnected) return;
    $("#togglePlay").innerHTML = svg("play", 19);
  };
  player.onended = () => {
    if (c.loop && player.isConnected) {
      seek(c, c.time?.[0] || 0);
      playback(c);
    }
  };
  function ready() {
    if (!player.isConnected) return;
    if (!c.duration && Number.isFinite(player.duration) && player.duration > 0) {
      c.duration = player.duration;
      c.time = [0, c.duration];
      $("#duration").textContent = shortTime(c.duration);
      $("#timing").innerHTML = timeline(c, data);
      bindTimeline(c, changed);
      changed("duration");
    }
    if (player.videoWidth && player.videoHeight) {
      if (!c.dimensions) c.dimensions = [player.videoWidth, player.videoHeight];
      bindSurface(c, player.videoWidth / player.videoHeight, changed);
    }
    if (c.now > 0) seek(c, c.now);
  }
  player.onloadedmetadata = ready;
  if (player.readyState >= 1) ready();
  player.onerror = () => {
    if (!player.isConnected || !player.getAttribute("src")) return;
    if ($("#still")) $("#still").hidden = false;
    c.canPlay = false;
    showSample(c, false);
    for (const b of $$('[data-do="play-selection"],#volume,#loop')) b.disabled = true;
    const failure = $("#mediaFailure");
    failure.hidden = false;
    failure.innerHTML = `No compatible decoder. ${btn("copy-command", null, "Copy the native command", "", "Copy reader command", "flat")}`;
    $("#coverPlay").hidden = true;
    $("#togglePlay").disabled = true;
  };
  if (player.error) player.onerror();
}
