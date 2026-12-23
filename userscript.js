// ==UserScript==
// @name         GeoFS Takeoff Callouts
// @namespace    http://tampermonkey.net/
// @version      1.6
// @description  Automatic takeoff callouts for GeoFS — uses V1/VR/V2 from GeoFS Better MCDU when set
// @author       You
// @match        https://www.geo-fs.com/*
// @match        https://geo-fs.com/*
// @grant        none
// ==/UserScript==

(() => {
    "use strict";

    const BASE_URL =
        "https://bruh0000-sad2.github.io/TAKEOFF-CALLOUTS/";

    const SOUNDS = {
        v1: "v1.wav",
        rotate: "rotate.wav",
        v2: "v2.wav",
        positiveClimb: "Positive%20Climb.wav"
    };

    const PROFILES = {
        jet:       { v1: 125, rotate: 135, v2: 145 },
        turboprop: { v1: 90, rotate: 100, v2: 110 },
        prop:      { v1: 55, rotate: 65, v2: 75 },
        default:   { v1: 100, rotate: 110, v2: 120 }
    };

    let enabled = true;
    let panel;
    let selectedProfile = "default";
    let lastCallout = "";
    let airborne = false;
    let climbTimer = null;
    let takeoffAltitude = null;
    let audioQueue = Promise.resolve();
    let lastMcduSpeeds = null;

    const audioCache = new Map();

    function log(...args) {
        console.log("[Takeoff Callouts]", ...args);
    }

    function updateStatus(message) {
        const status = panel?.querySelector("#tc-status");
        if (status) status.textContent = message;
    }

    function updateMcduHint() {
        const el = panel?.querySelector("#tc-mcdu");
        if (!el) return;
        const s = getMcduSpeeds();
        if (s && (s.v1 != null || s.rotate != null || s.v2 != null)) {
            el.textContent =
                "MCDU speeds: V1 " + (s.v1 ?? "—") +
                "  VR " + (s.rotate ?? "—") +
                "  V2 " + (s.v2 ?? "—");
            el.style.color = "#7CFF9A";
        } else {
            el.textContent = "MCDU speeds: not set (using profile)";
            el.style.color = "#999";
        }
    }

    /**
     * Speeds published by GeoFS Better MCDU (PERF TAKE OFF page).
     * window.GeoFSTakeoffSpeeds = { v1, rotate|vr, v2, source, updatedAt }
     */
    function getMcduSpeeds() {
        const src =
            window.GeoFSTakeoffSpeeds ||
            window.geofsMcduTakeoffSpeeds ||
            (window.geofsMcdu && typeof window.geofsMcdu.getTakeoffSpeeds === "function"
                ? window.geofsMcdu.getTakeoffSpeeds()
                : null);

        if (!src) return null;

        const v1 = toSpeed(src.v1);
        const rotate = toSpeed(src.rotate != null ? src.rotate : src.vr);
        const v2 = toSpeed(src.v2);

        if (v1 == null && rotate == null && v2 == null) return null;
        return { v1, rotate, v2 };
    }

    function toSpeed(v) {
        if (v == null || v === "") return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 30 && n <= 250 ? n : null;
    }

    function getAircraft() {
        return window.geofs?.aircraft?.instance;
    }

    function isOnGround() {
        const aircraft = getAircraft();
        if (!aircraft) return false;
        if (typeof aircraft.groundContact === "boolean") {
            return aircraft.groundContact;
        }
        if (typeof aircraft.isOnGround === "boolean") {
            return aircraft.isOnGround;
        }
        return false;
    }

    function getSpeedKnots() {
        const aircraft = getAircraft();
        if (!aircraft) return null;

        const candidates = [
            aircraft.trueAirSpeed,
            aircraft.airspeed,
            aircraft.speed,
            aircraft.groundSpeed,
            aircraft.velocity,
            aircraft.speedKts
        ];

        for (const value of candidates) {
            if (typeof value === "number" && Number.isFinite(value)) {
                return value <= 180 ? value * 1.94384 : value;
            }
        }

        // GeoFS animation values (often KIAS)
        const anim = window.geofs?.animation?.values;
        if (anim) {
            for (const key of ["kias", "airSpeed", "groundSpeedKnt"]) {
                const v = anim[key];
                if (typeof v === "number" && Number.isFinite(v) && v > 0) {
                    return v;
                }
            }
        }

        return null;
    }

    function getAltitude() {
        const aircraft = getAircraft();
        if (!aircraft) return null;

        const altitude =
            aircraft.llaLocation?.[2] ??
            aircraft.altitude ??
            aircraft.position?.[2];

        return typeof altitude === "number" ? altitude : null;
    }

    function getAircraftProfile() {
        const name = (
            document.title + " " +
            (getAircraft()?.name || "")
        ).toLowerCase();

        if (/airbus|boeing|jet|737|747|a320|a330|a350/.test(name))
            return "jet";

        if (/dash|atr|turboprop|king air/.test(name))
            return "turboprop";

        if (/cessna|piper|prop|bonanza/.test(name))
            return "prop";

        return selectedProfile;
    }

    /** Prefer MCDU PERF speeds when all required values exist; else profile. */
    function getActiveSpeeds() {
        const mcdu = getMcduSpeeds();
        const profile = PROFILES[getAircraftProfile()] || PROFILES.default;

        if (!mcdu) {
            return { ...profile, source: "profile" };
        }

        // Use MCDU value when set, otherwise fall back to profile for that field
        return {
            v1: mcdu.v1 != null ? mcdu.v1 : profile.v1,
            rotate: mcdu.rotate != null ? mcdu.rotate : profile.rotate,
            v2: mcdu.v2 != null ? mcdu.v2 : profile.v2,
            source: "mcdu+profile"
        };
    }

    function playAudio(name) {
        audioQueue = audioQueue.then(async () => {
            const file = SOUNDS[name];
            if (!file) throw new Error("Unknown audio: " + name);

            const url = BASE_URL + file;
            let blobURL = audioCache.get(name);

            if (!blobURL) {
                const response = await fetch(url, {
                    cache: "no-store"
                });

                if (!response.ok) {
                    throw new Error(
                        "HTTP " + response.status + ": " + file
                    );
                }

                const blob = await response.blob();

                if (!blob.size) {
                    throw new Error("Empty audio file: " + file);
                }

                blobURL = URL.createObjectURL(blob);
                audioCache.set(name, blobURL);
            }

            await new Promise((resolve, reject) => {
                const audio = new Audio(blobURL);
                const timeout = setTimeout(() => {
                    audio.pause();
                    reject(new Error("Audio timeout: " + file));
                }, 15000);

                audio.onended = () => {
                    clearTimeout(timeout);
                    resolve();
                };

                audio.onerror = () => {
                    clearTimeout(timeout);
                    reject(new Error(
                        "Audio failed: " + file +
                        " | Code: " +
                        (audio.error?.code ?? "unknown")
                    ));
                };

                audio.play().catch(error => {
                    clearTimeout(timeout);
                    reject(error);
                });
            });
        }).catch(error => {
            log("Playback error:", error);
            updateStatus("Audio error — check console");
            throw error;
        });

        return audioQueue;
    }

    function callout(name, label) {
        lastCallout = name;
        updateStatus(label);
        playAudio(name);
    }

    function resetTakeoff() {
        lastCallout = "";
        airborne = false;
        takeoffAltitude = null;

        if (climbTimer) {
            clearTimeout(climbTimer);
            climbTimer = null;
        }

        updateStatus("Ready for takeoff");
        updateMcduHint();
        log("Takeoff reset.");
    }

    function testAudio() {
        updateStatus("Testing audio...");
        audioQueue = Promise.resolve();

        playAudio("v1")
            .then(() => playAudio("rotate"))
            .then(() => playAudio("v2"))
            .then(() => playAudio("positiveClimb"))
            .then(() => {
                updateStatus("Audio test passed");
                log("Audio test passed.");
            })
            .catch(error => {
                updateStatus("Audio test failed");
                log("Test failed:", error);
            });
    }

    function update() {
        updateMcduHint();

        if (!enabled) return;

        const aircraft = getAircraft();
        if (!aircraft) return;

        const ground = isOnGround();
        const speed = getSpeedKnots();

        // AIRBORNE: never trigger V1, ROTATE or V2.
        if (!ground) {
            if (!airborne) {
                airborne = true;
                takeoffAltitude = getAltitude();

                climbTimer = setTimeout(() => {
                    if (!enabled || isOnGround()) return;

                    const altitude = getAltitude();

                    if (
                        altitude !== null &&
                        takeoffAltitude !== null &&
                        altitude > takeoffAltitude &&
                        lastCallout !== "positiveClimb"
                    ) {
                        callout(
                            "positiveClimb",
                            "POSITIVE CLIMB"
                        );
                    }
                }, 1500);
            }

            return;
        }

        // GROUND ONLY: V1, ROTATE and V2.
        if (speed === null) return;

        const profile = getActiveSpeeds();

        if (speed >= profile.v1 && lastCallout === "") {
            callout("v1", "V1 (" + profile.v1 + ")");
            return;
        }

        if (
            speed >= profile.rotate &&
            lastCallout === "v1"
        ) {
            callout("rotate", "ROTATE (" + profile.rotate + ")");
            return;
        }

        if (
            speed >= profile.v2 &&
            lastCallout === "rotate"
        ) {
            callout("v2", "V2 (" + profile.v2 + ")");
            return;
        }
    }

    function createPanel() {
        panel = document.createElement("div");

        panel.innerHTML = `
            <div id="tc-header">
                <b>TAKEOFF CALLOUTS</b>
                <span id="tc-close" style="cursor:pointer">✕</span>
            </div>

            <div style="padding:12px">
                <div id="tc-status">Ready for takeoff</div>
                <div id="tc-mcdu" style="margin-top:6px;font-size:11px;color:#999">MCDU speeds: not set</div>

                <label>Aircraft profile (fallback)</label>
                <select id="tc-profile">
                    <option value="default">Default</option>
                    <option value="jet">Jet</option>
                    <option value="turboprop">Turboprop</option>
                    <option value="prop">Propeller</option>
                </select>

                <button id="tc-toggle">Disable system</button>
                <button id="tc-test">TEST AUDIO</button>
                <button id="tc-reset">RESET TAKEOFF</button>

                <small>Press K to open/close. V1/VR/V2 from Better MCDU PERF page override the profile when set.</small>
            </div>
        `;

        Object.assign(panel.style, {
            position: "fixed",
            top: "120px",
            left: "30px",
            width: "250px",
            background: "#171717",
            color: "white",
            border: "1px solid #555",
            borderRadius: "8px",
            zIndex: "999999",
            fontFamily: "Arial, sans-serif",
            fontSize: "13px",
            display: "none",
            boxShadow: "0 4px 15px #0008"
        });

        const header = panel.querySelector("#tc-header");

        Object.assign(header.style, {
            padding: "10px",
            background: "#292929",
            cursor: "move",
            display: "flex",
            justifyContent: "space-between"
        });

        panel.querySelectorAll("button, select").forEach(element => {
            Object.assign(element.style, {
                width: "100%",
                marginTop: "8px",
                padding: "7px",
                cursor: "pointer"
            });
        });

        panel.querySelector("label").style.display = "block";
        panel.querySelector("label").style.marginTop = "12px";

        document.body.appendChild(panel);

        panel.querySelector("#tc-close").onclick = () => {
            panel.style.display = "none";
        };

        panel.querySelector("#tc-profile").onchange = event => {
            selectedProfile = event.target.value;
            resetTakeoff();
        };

        panel.querySelector("#tc-toggle").onclick = event => {
            enabled = !enabled;

            event.target.textContent = enabled
                ? "Disable system"
                : "Enable system";

            if (!enabled) resetTakeoff();

            updateStatus(
                enabled ? "System enabled" : "System disabled"
            );
        };

        panel.querySelector("#tc-test").onclick = testAudio;
        panel.querySelector("#tc-reset").onclick = resetTakeoff;

        let dragging = false;
        let offsetX = 0;
        let offsetY = 0;

        header.addEventListener("mousedown", event => {
            if (event.target.id === "tc-close") return;

            dragging = true;
            offsetX = event.clientX - panel.offsetLeft;
            offsetY = event.clientY - panel.offsetTop;
        });

        document.addEventListener("mousemove", event => {
            if (!dragging) return;

            panel.style.left =
                event.clientX - offsetX + "px";

            panel.style.top =
                event.clientY - offsetY + "px";
        });

        document.addEventListener("mouseup", () => {
            dragging = false;
        });
    }

    function start() {
        createPanel();

        document.addEventListener("keydown", event => {
            if (event.code !== "KeyK") return;

            if (
                event.target instanceof HTMLInputElement ||
                event.target instanceof HTMLSelectElement ||
                event.target instanceof HTMLTextAreaElement
            ) return;

            panel.style.display =
                panel.style.display === "none"
                    ? "block"
                    : "none";
        });

        // Live updates when MCDU publishes new speeds
        window.addEventListener("geofs-mcdu-speeds", (e) => {
            lastMcduSpeeds = e.detail;
            updateMcduHint();
            log("MCDU speeds updated:", e.detail);
        });

        setInterval(update, 100);

        log("Loaded v1.6. Press K to open the panel.");
        log("Reads V1/VR/V2 from window.GeoFSTakeoffSpeeds (Better MCDU).");
        log("Audio folder:", BASE_URL);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
    } else {
        start();
    }
})();
