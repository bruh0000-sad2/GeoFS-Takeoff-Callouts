
// ==UserScript==
// @name         GeoFS TCAS System
// @namespace    http://tampermonkey.net/
// @version      2.6
// @description  GeoFS TCAS simulator with audio, movable UI and diagnostics
// @author       NOT AMYY
// @match        https://www.geo-fs.com/*
// @match        https://geo-fs.com/*
// @grant        none
// ==/UserScript==

(function () {
    "use strict";

    console.log("[TCAS] GeoFS TCAS System v2.6 starting...");

    // ==========================================
    // AUDIO SETTINGS
    // ==========================================

    const AUDIO_BASE =
        "https://bruh0000-sad2.github.io/TCAS-Audio/";

    const AUDIO = {
        traffic: "737-tcas-traffic.wav",
        clear: "clear-of-conflict.wav",
        descend: "descend-descend.wav",
        increaseDescend: "increase-descend.wav",

        // BOTH MAINTAIN CALLOUTS
        crossingMaintain:
            "maintain-vertical-speed-crossing-maintain.wav",

        maintain:
            "maintain-vertical-speed-maintain.wav",

        monitor: "monitor-vertical-speed.wav",
        climbNow: "tcas-climb-now.wav",
        increaseClimb: "tcas-increase-climb-fixed.wav",

        testPass: "tcas-test-pass.wav",
        testFail: "tcas-test-fail.wav"
    };

    const TEST_SEQUENCE = [
        "traffic",
        "monitor",
        "descend",
        "increaseDescend",
        "maintain",
        "crossingMaintain",
        "climbNow",
        "increaseClimb",
        "clear"
    ];

    // ==========================================
    // SETTINGS
    // ==========================================

    const SETTINGS = {
        enabled: true,
        testRunning: false,
        alertDistance: 5,
        criticalDistance: 2,
        alertAltitude: 1200,
        criticalAltitude: 600,
        updateInterval: 1000
    };

    let currentAudio = null;
    let currentTestName = null;
    let testCancelled = false;
    let lastAlert = "";
    let lastAlertTime = 0;

    // ==========================================
    // AUDIO FUNCTIONS
    // ==========================================

    function audioURL(name) {
        return AUDIO_BASE + AUDIO[name];
    }

    function stopAudio() {
        if (currentAudio) {
            currentAudio.pause();
            currentAudio.currentTime = 0;
            currentAudio = null;
        }
    }

    function play(name) {
        if (!AUDIO[name]) {
            console.error("[TCAS] Unknown audio:", name);
            return;
        }

        stopAudio();

        const sound = new Audio(audioURL(name));
        currentAudio = sound;

        sound.play().catch(error => {
            console.error(
                "[TCAS] AUDIO PLAYBACK FAILED:",
                AUDIO[name],
                error
            );

            if (currentAudio === sound) {
                currentAudio = null;
            }

            setStatus("AUDIO FAILED: " + AUDIO[name]);
        });

        sound.addEventListener("ended", () => {
            if (currentAudio === sound) {
                currentAudio = null;
            }
        });

        sound.addEventListener("error", () => {
            console.error(
                "[TCAS] FAILED AUDIO:",
                name,
                sound.error
            );

            if (currentAudio === sound) {
                currentAudio = null;
            }

            setStatus("AUDIO FAILED: " + AUDIO[name]);
        });
    }

    function preloadAudio() {
        Object.keys(AUDIO).forEach(name => {
            const sound = new Audio();
            sound.src = audioURL(name);
            sound.preload = "auto";
            sound.load();
        });

        console.log("[TCAS] Audio preload complete.");
    }

    // ==========================================
    // TEST AUDIO PLAYBACK
    // ==========================================

    function playTestSound(name) {
        return new Promise((resolve, reject) => {
            const sound = new Audio(audioURL(name));
            let finished = false;

            currentAudio = sound;

            const timeout = setTimeout(() => {
                fail(new Error("Audio playback timed out."));
            }, 30000);

            function cleanup() {
                clearTimeout(timeout);
                sound.removeEventListener("ended", success);
                sound.removeEventListener("error", onError);

                if (currentAudio === sound) {
                    currentAudio = null;
                }
            }

            function success() {
                if (finished) return;
                finished = true;
                cleanup();
                resolve();
            }

            function fail(error) {
                if (finished) return;
                finished = true;

                sound.pause();
                cleanup();
                reject(error);
            }

            function onError() {
                fail(new Error(
                    "Audio loading/decoding error. Code: " +
                    (sound.error ? sound.error.code : "unknown")
                ));
            }

            sound.addEventListener("ended", success);
            sound.addEventListener("error", onError);

            sound.play().catch(fail);
        });
    }

    async function runTest() {
        if (SETTINGS.testRunning) return;

        SETTINGS.testRunning = true;
        testCancelled = false;

        testButton.disabled = true;
        setStatus("TCAS TEST STARTING...");

        console.log("[TCAS] Starting audio test.");

        try {
            for (const name of TEST_SEQUENCE) {
                if (testCancelled) {
                    throw new Error("Test cancelled.");
                }

                currentTestName = name;

                setStatus("PLAYING: " + AUDIO[name]);

                console.log(
                    "[TCAS] TEST AUDIO:",
                    AUDIO[name]
                );

                await playTestSound(name);

                await new Promise(resolve =>
                    setTimeout(resolve, 350)
                );
            }

            currentTestName = null;
            setStatus("TCAS TEST PASSED");

            console.log("[TCAS] TEST PASSED.");

            play("testPass");

        } catch (error) {
            console.error(
                "[TCAS] FAILED AUDIO:",
                currentTestName,
                error
            );

            currentTestName = null;
            stopAudio();

            setStatus(
                "FAILED: " +
                (AUDIO[currentTestName] || "TEST AUDIO")
            );

            play("testFail");

        } finally {
            SETTINGS.testRunning = false;
            testButton.disabled = false;
        }
    }

    // ==========================================
    // GEOFS AIRCRAFT DATA
    // ==========================================

    function getOwnAircraft() {
        return window.geofs?.aircraft?.instance || null;
    }

    function getOwnPosition() {
        const aircraft = getOwnAircraft();

        if (!aircraft) return null;

        if (typeof aircraft.getCoordinates === "function") {
            return aircraft.getCoordinates();
        }

        return aircraft.llaLocation ||
            aircraft.lla ||
            aircraft.coordinates ||
            null;
    }

    function isOnGround() {
        const aircraft = getOwnAircraft();

        if (!aircraft) return false;

        return aircraft.groundContact === true ||
            aircraft.isOnGround === true;
    }

    function getTraffic() {
        const multiplayer = window.multiplayer;

        if (!multiplayer) return [];

        return multiplayer.visibleUsers ||
            multiplayer.users ||
            [];
    }

    // ==========================================
    // DISTANCE CALCULATIONS
    // ==========================================

    function toRadians(value) {
        return value * Math.PI / 180;
    }

    function distanceNM(a, b) {
        if (!a || !b) return Infinity;

        const lat1 = Number(a[0]);
        const lon1 = Number(a[1]);
        const lat2 = Number(b[0]);
        const lon2 = Number(b[1]);

        if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) {
            return Infinity;
        }

        const dLat = toRadians(lat2 - lat1);
        const dLon = toRadians(lon2 - lon1);

        const value =
            Math.sin(dLat / 2) ** 2 +
            Math.cos(toRadians(lat1)) *
            Math.cos(toRadians(lat2)) *
            Math.sin(dLon / 2) ** 2;

        const distance =
            2 * 3440.065 *
            Math.atan2(
                Math.sqrt(value),
                Math.sqrt(1 - value)
            );

        return distance;
    }

    function getAltitude(position) {
        if (!position) return 0;
        return Number(position[2]) || 0;
    }

    // ==========================================
    // TRAFFIC DETECTION
    // ==========================================

    function getTrafficPosition(user) {
        return user?.lastUpdate?.co ||
            user?.referencePoint?.lla ||
            user?.llaLocation ||
            user?.coordinates ||
            null;
    }

    function getNearestTraffic() {
        const ownPosition = getOwnPosition();

        if (!ownPosition) return null;

        let nearest = null;

        for (const user of getTraffic()) {
            const trafficPosition = getTrafficPosition(user);

            if (!trafficPosition) continue;

            const distance =
                distanceNM(ownPosition, trafficPosition);

            const altitudeDifference = Math.abs(
                getAltitude(ownPosition) -
                getAltitude(trafficPosition)
            );

            if (!nearest || distance < nearest.distance) {
                nearest = {
                    distance,
                    altitudeDifference
                };
            }
        }

        return nearest;
    }

    // ==========================================
    // TCAS SIMULATOR LOGIC
    // ==========================================

    function processTCAS() {
        if (!SETTINGS.enabled) {
            setStatus("TCAS DISABLED");
            return;
        }

        if (isOnGround()) {
            setStatus("TCAS GROUND INHIBIT");
            lastAlert = "";
            return;
        }

        const traffic = getNearestTraffic();

        if (!traffic) {
            setStatus("TCAS STANDBY");
            return;
        }

        const {
            distance,
            altitudeDifference
        } = traffic;

        if (
            distance > SETTINGS.alertDistance ||
            altitudeDifference > SETTINGS.alertAltitude
        ) {
            if (lastAlert !== "clear") {
                lastAlert = "clear";
                setStatus("CLEAR OF CONFLICT");
                play("clear");
            }
            return;
        }

        if (
            distance <= SETTINGS.criticalDistance &&
            altitudeDifference <= SETTINGS.criticalAltitude
        ) {
            if (lastAlert !== "descend") {
                lastAlert = "descend";
                setStatus("TRAFFIC ALERT: DESCEND");
                play("descend");
            }
            return;
        }

        if (lastAlert !== "traffic") {
            lastAlert = "traffic";
            setStatus("TRAFFIC DETECTED");
            play("traffic");
        }
    }

    // ==========================================
    // USER INTERFACE
    // ==========================================

    const panel = document.createElement("div");

    panel.id = "geofs-tcas-panel";

    panel.style.cssText = `
        position: fixed;
        top: 120px;
        right: 30px;
        width: 270px;
        background: #101820;
        color: white;
        border: 2px solid #00aaff;
        border-radius: 10px;
        z-index: 999999;
        font-family: Arial, sans-serif;
        padding: 12px;
        display: none;
        box-shadow: 0 4px 15px rgba(0,0,0,.5);
    `;

    panel.innerHTML = `
        <div id="tcas-header" style="
            cursor: move;
            font-size: 17px;
            font-weight: bold;
            padding: 5px;
            margin-bottom: 10px;
            background: #172b3a;
            border-radius: 5px;
        ">
            GEOFS TCAS SYSTEM
            <span style="float:right;">✈</span>
        </div>

        <div id="tcas-status" style="
            background: #202d38;
            padding: 10px;
            border-radius: 5px;
            margin-bottom: 10px;
            font-weight: bold;
            font-size: 13px;
        ">
            TCAS INITIALIZING...
        </div>

        <button id="tcas-toggle" style="
            width:100%;
            padding:9px;
            margin-bottom:7px;
            cursor:pointer;
        ">DISABLE TCAS</button>

        <button id="tcas-test" style="
            width:100%;
            padding:9px;
            cursor:pointer;
        ">RUN TCAS TEST</button>

        <div style="
            font-size:10px;
            text-align:center;
            color:#aaa;
            margin-top:10px;
        ">
            SIMULATION ONLY · PRESS T TO TOGGLE
        </div>
    `;

    document.body.appendChild(panel);

    const statusElement =
        panel.querySelector("#tcas-status");

    const toggleButton =
        panel.querySelector("#tcas-toggle");

    const testButton =
        panel.querySelector("#tcas-test");

    function setStatus(message) {
        statusElement.textContent = message;
    }

    toggleButton.addEventListener("click", () => {
        SETTINGS.enabled = !SETTINGS.enabled;

        toggleButton.textContent = SETTINGS.enabled
            ? "DISABLE TCAS"
            : "ENABLE TCAS";

        setStatus(
            SETTINGS.enabled
                ? "TCAS ENABLED"
                : "TCAS DISABLED"
        );

        lastAlert = "";
    });

    testButton.addEventListener("click", runTest);

    // ==========================================
    // MOVABLE PANEL
    // ==========================================

    const header = panel.querySelector("#tcas-header");

    let dragging = false;
    let dragOffsetX = 0;
    let dragOffsetY = 0;

    header.addEventListener("mousedown", event => {
        dragging = true;

        const rect = panel.getBoundingClientRect();

        dragOffsetX = event.clientX - rect.left;
        dragOffsetY = event.clientY - rect.top;

        panel.style.right = "auto";
    });

    document.addEventListener("mousemove", event => {
        if (!dragging) return;

        panel.style.left =
            (event.clientX - dragOffsetX) + "px";

        panel.style.top =
            (event.clientY - dragOffsetY) + "px";
    });

    document.addEventListener("mouseup", () => {
        dragging = false;
    });

    // ==========================================
    // T KEY TOGGLE
    // ==========================================

    document.addEventListener("keydown", event => {
        const target = event.target;

        const typing =
            target &&
            (
                target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.isContentEditable
            );

        if (
            event.key.toLowerCase() === "t" &&
            !typing &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.metaKey
        ) {
            panel.style.display =
                panel.style.display === "none"
                    ? "block"
                    : "none";
        }
    });

    // ==========================================
    // STARTUP
    // ==========================================

    preloadAudio();

    setStatus("TCAS READY");

    setInterval(
        processTCAS,
        SETTINGS.updateInterval
    );

    console.log("[TCAS] GeoFS TCAS System v2.6 loaded.");

})();
