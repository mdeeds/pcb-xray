/**
 * PCB X-Ray Aligner
 * Pure JavaScript Module
 */

// State
const state = {
    imgFront: null, // HTMLImageElement
    imgBack: null,  // HTMLImageElement (Pre-flipped canvas)
    canvasMain: document.getElementById('canvas-main'),
    canvasUI: document.getElementById('canvas-ui'),
    ctxMain: document.getElementById('canvas-main').getContext('2d', { willReadFrequently: true }),
    ctxUI: document.getElementById('canvas-ui').getContext('2d'),
    width: 800,
    height: 600,

    // View Transform
    view: { x: 0, y: 0, scale: 1 },
    imgDims: { w: 0, h: 0 },

    // Control Points: { pA: {x,y}, pB: {x,y}, pM: {x,y} }
    // pA: coord in Front Image, pB: coord in Back Image, pM: coord on Screen
    controlPoints: [],

    opacity: 0.5,

    // Interaction
    isDragging: false,
    dragIndex: -1,
    selectedIndex: -1,
    dragMode: null, // 'move' (moving pM) or 'warp' (adjusting pA/pB relative to pM)
    dragStartMouse: { x: 0, y: 0 },
    dragStartPoint: null, // Snapshot of point data at drag start

    // Annotations stored as DOM elements in the layer, but we track them to update positions
    // We will attach 'worldX' and 'worldY' properties to the DOM elements directly.

    renderPending: false,
    lowResPreview: true // Use lower resolution during interaction
};

let db; // IndexedDB instance

const debounce = (func, delay) => {
    let timeout;
    return function (...args) {
        const context = this;
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(context, args), delay);
    };
};

/**
 * Database Persistence
 */
function initDB() {
    const request = indexedDB.open('pcb-xray-db', 1);

    request.onupgradeneeded = e => {
        const dbInstance = e.target.result;
        if (!dbInstance.objectStoreNames.contains('persist')) {
            dbInstance.createObjectStore('persist', { keyPath: 'key' });
        }
    };

    request.onsuccess = e => {
        db = e.target.result;
        loadStateFromDB().then(async (savedState) => {
            if (savedState.controlPoints) {
                state.controlPoints = savedState.controlPoints;
            }
            if (savedState.view) {
                state.view = savedState.view;
            }

            const [frontImg, backImgAsImage] = await Promise.all([
                loadImageFromURL(savedState.imgFront),
                loadImageFromURL(savedState.imgBack)
            ]);

            if (frontImg) {
                state.imgFront = frontImg;
            }
            if (backImgAsImage) {
                const flipCanvas = document.createElement('canvas');
                flipCanvas.width = backImgAsImage.width;
                flipCanvas.height = backImgAsImage.height;
                const fCtx = flipCanvas.getContext('2d');
                fCtx.drawImage(backImgAsImage, 0, 0);
                state.imgBack = flipCanvas;
            }

            resizeCanvas();
            const ref = state.imgFront || state.imgBack;
            if (ref) {
                state.imgDims.w = ref.width;
                state.imgDims.h = ref.height;
                if (!savedState.view) {
                    fitView();
                }
            }
            requestRender();
        }).catch(err => {
            console.error("Failed to load state from DB:", err);
            resizeCanvas(); // Start fresh
            drawUI();
        });
    };

    request.onerror = e => {
        console.error("IndexedDB error:", e.target.errorCode);
        resizeCanvas(); // Start fresh
        drawUI();
    };
}

function reqToPromise(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function loadStateFromDB() {
    if (!db) return {};
    const transaction = db.transaction('persist', 'readonly');
    const store = transaction.objectStore('persist');
    const [frontData, backData, pointsData, viewData] = await Promise.all([
        reqToPromise(store.get('imgFront')),
        reqToPromise(store.get('imgBack')),
        reqToPromise(store.get('controlPoints')),
        reqToPromise(store.get('view'))
    ]);
    return {
        imgFront: frontData ? frontData.value : null,
        imgBack: backData ? backData.value : null,
        controlPoints: pointsData ? pointsData.value : null,
        view: viewData ? viewData.value : null,
    };
}

function loadImageFromURL(url) {
    return new Promise((resolve) => {
        if (!url) return resolve(null);
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
    });
}

const debouncedSaveState = debounce(() => saveFullState(), 500);

function saveFullState() {
    if (!db) return;
    const transaction = db.transaction('persist', 'readwrite');
    const store = transaction.objectStore('persist');

    store.put({ key: 'controlPoints', value: state.controlPoints });
    store.put({ key: 'view', value: state.view });

    if (state.imgFront) {
        store.put({ key: 'imgFront', value: state.imgFront.src });
    } else {
        store.delete('imgFront');
    }

    if (state.imgBack) {
        store.put({ key: 'imgBack', value: state.imgBack.toDataURL() });
    } else {
        store.delete('imgBack');
    }
}

/**
 * Initialization
 */
function init() {
    // Event Listeners
    document.getElementById('input-front').addEventListener('change', (e) => handleImageUpload(e, 'front'));
    document.getElementById('input-back').addEventListener('change', (e) => handleImageUpload(e, 'back'));

    document.getElementById('slider-opacity').addEventListener('input', (e) => {
        state.opacity = parseFloat(e.target.value);
        requestRender();
    });

    document.getElementById('btn-add-text').addEventListener('click', addAnnotation);

    // Canvas Interaction
    const container = document.getElementById('canvas-container');

    container.addEventListener('mousedown', handleMouseDown);
    container.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('resize', () => {
        resizeCanvas();
        requestRender();
    });
    window.addEventListener('keydown', handleKeyDown);

    // Initial load from DB or fresh start
    initDB();
}

/**
 * Coordinate Utils
 * World = Image Coordinates (Original Resolution)
 * Screen = Canvas Coordinates (ViewPort)
 */
function screenToWorld(sx, sy) {
    return {
        x: (sx - state.view.x) / state.view.scale,
        y: (sy - state.view.y) / state.view.scale
    };
}

function worldToScreen(wx, wy) {
    return {
        x: wx * state.view.scale + state.view.x,
        y: wy * state.view.scale + state.view.y
    };
}

/**
 * Image Handling
 */
function handleImageUpload(e, type) {
    const file = e.target.files[0];
    if (!file) return;

    // Clear control points when a new image is loaded
    state.controlPoints = [];
    state.selectedIndex = -1;
    state._cacheA = null;
    state._cacheB = null;

    const reader = new FileReader();
    reader.onload = (event) => {
        const img = new Image();
        img.onload = () => {
            if (type === 'front') {
                state.imgFront = img;
            } else {
                // Automatically flip back image horizontally
                const flipCanvas = document.createElement('canvas');
                flipCanvas.width = img.width;
                flipCanvas.height = img.height;
                const fCtx = flipCanvas.getContext('2d');
                fCtx.scale(-1, 1);
                fCtx.drawImage(img, -img.width, 0);
                state.imgBack = flipCanvas; // Store as canvas for easy sampling
            }

            // Update Image Dimensions
            const ref = state.imgFront || state.imgBack;
            if (ref) {
                state.imgDims.w = ref.width;
                state.imgDims.h = ref.height;
            }

            // Fit view to screen if this is the first image or both are loaded
            if (state.imgFront && state.imgBack) {
                fitView();
            } else if ((state.imgFront && !state.imgBack) || (!state.imgFront && state.imgBack)) {
                fitView();
            }

            saveFullState();
            requestRender();
        };
        img.src = event.target.result;
    };
    reader.readAsDataURL(file);
}

function resizeCanvas() {
    const container = document.getElementById('canvas-container');
    const w = container.clientWidth;
    const h = container.clientHeight;

    state.width = w;
    state.height = h;
    state.canvasMain.width = w;
    state.canvasMain.height = h;
    state.canvasUI.width = w;
    state.canvasUI.height = h;
}

function fitView() {
    if (state.imgDims.w === 0) return;
    // Fit image inside canvas with margin
    const margin = 20;
    const availW = state.width - margin * 2;
    const availH = state.height - margin * 2;
    const scale = Math.min(availW / state.imgDims.w, availH / state.imgDims.h);

    state.view.scale = scale;
    state.view.x = (state.width - state.imgDims.w * scale) / 2;
    state.view.y = (state.height - state.imgDims.h * scale) / 2;
}

/**
 * Input Handling
 */
function getMousePos(e) {
    const rect = state.canvasMain.getBoundingClientRect();
    return {
        x: (e.clientX - rect.left),
        y: (e.clientY - rect.top)
    };
}

function handleWheel(e) {
    e.preventDefault();
    const pos = getMousePos(e);

    // Calculate World position before zoom
    const worldPos = screenToWorld(pos.x, pos.y);

    const zoomIntensity = 0.1;
    const delta = e.deltaY > 0 ? -zoomIntensity : zoomIntensity;
    const newScale = state.view.scale * (1 + delta);

    // Clamp scale
    if (newScale < 0.05 || newScale > 50) return;

    state.view.scale = newScale;

    // Adjust pan so worldPos remains under mouse
    state.view.x = pos.x - worldPos.x * state.view.scale;
    state.view.y = pos.y - worldPos.y * state.view.scale;

    debouncedSaveState();
    requestRender(true); // Fast preview
    // Debounce full render? For now just rely on next frame
}

function handleKeyDown(e) {
    // Allow deleting annotations with Ctrl-Delete while editing
    if (e.target.tagName === 'INPUT' && e.ctrlKey && e.key === 'Delete') {
        e.preventDefault();
        const annotation = e.target.parentElement;
        if (annotation && annotation.classList.contains('annotation')) {
            annotation.remove();
        }
        return;
    }

    // Don't delete points if user is typing in a label
    if (e.target.tagName === 'INPUT') return;

    if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedIndex !== -1) {
            state.controlPoints.splice(state.selectedIndex, 1);
            state.selectedIndex = -1;
            saveFullState();
            requestRender();
        }
    }
}

function handleMouseDown(e) {
    const pos = getMousePos(e);

    // Check for existing points
    const hitDist = 10;
    let hitIndex = -1;

    for (let i = 0; i < state.controlPoints.length; i++) {
        const cp = state.controlPoints[i];
        const screenP = worldToScreen(cp.pM.x, cp.pM.y);
        const dx = screenP.x - pos.x;
        const dy = screenP.y - pos.y;
        if (Math.sqrt(dx * dx + dy * dy) < hitDist) {
            hitIndex = i;
            break;
        }
    }

    if (e.shiftKey) {
        // Add new point
        // Convert screen click to world coordinate
        const worldPos = screenToWorld(pos.x, pos.y);

        // Calculate offsets to maintain current warp
        let offAx = 0, offAy = 0, offBx = 0, offBy = 0;
        if (state.controlPoints.length > 0) {
            let sumW = 0;
            let sumWAx = 0, sumWAy = 0;
            let sumWBx = 0, sumWBy = 0;
            const eps = 1e-6;

            for (const cp of state.controlPoints) {
                const distSq = (worldPos.x - cp.pM.x) ** 2 + (worldPos.y - cp.pM.y) ** 2;
                const w = 1 / (distSq + eps);

                sumW += w;
                sumWAx += w * (cp.pA.x - cp.pM.x);
                sumWAy += w * (cp.pA.y - cp.pM.y);
                sumWBx += w * (cp.pB.x - cp.pM.x);
                sumWBy += w * (cp.pB.y - cp.pM.y);
            }

            if (sumW > 0) {
                offAx = sumWAx / sumW;
                offAy = sumWAy / sumW;
                offBx = sumWBx / sumW;
                offBy = sumWBy / sumW;
            }
        }

        const newPoint = {
            pM: { ...worldPos },
            pA: { x: worldPos.x + offAx, y: worldPos.y + offAy },
            pB: { x: worldPos.x + offBx, y: worldPos.y + offBy }
        };
        state.controlPoints.push(newPoint);
        state.dragIndex = state.controlPoints.length - 1;
        state.selectedIndex = state.dragIndex;
        state.isDragging = true;
        state.dragMode = 'move'; // Dragging newly created point moves it
        state.dragStartMouse = pos;
        drawUI();
        requestRender();
        return;
    }

    if (hitIndex !== -1) {
        state.selectedIndex = hitIndex;
        state.isDragging = true;
        state.dragIndex = hitIndex;
        state.dragStartMouse = pos;

        // Ctrl click = Warp mode (adjust A/B relative to M)
        // Normal click = Move mode (move M, A, and B together)
        state.dragMode = e.ctrlKey ? 'warp' : 'move';

        // Deep copy for drag start state
        state.dragStartPoint = JSON.parse(JSON.stringify(state.controlPoints[hitIndex]));
    } else {
        state.selectedIndex = -1;
        drawUI();
    }
}

function handleMouseMove(e) {
    if (!state.isDragging) return;

    const pos = getMousePos(e);
    const dx = pos.x - state.dragStartMouse.x;
    const dy = pos.y - state.dragStartMouse.y;

    // Convert delta to World Space
    const dWorldX = dx / state.view.scale;
    const dWorldY = dy / state.view.scale;

    const point = state.controlPoints[state.dragIndex];
    const start = state.dragStartPoint;

    if (state.dragMode === 'move') {
        // Move everything: Screen point and Source points
        // This basically moves the pin without changing the warping
        point.pM.x = start.pM.x + dWorldX;
        point.pM.y = start.pM.y + dWorldY;

        point.pA.x = start.pA.x + dWorldX;
        point.pA.y = start.pA.y + dWorldY;
        point.pB.x = start.pB.x + dWorldX;
        point.pB.y = start.pB.y + dWorldY;
    }
    else if (state.dragMode === 'warp') {
        // Warping: "Dragging moves the points in opposite directions relative to their rendered center"
        // We keep pM (screen location) fixed? Or do we move pM?
        // README says: "pulling the local regions of both images into perfect alignment".
        // Implementation: We adjust P_A and P_B offsets.

        // If I drag mouse RIGHT (positive dx):
        // I want Image A to move Right? Or Image B to move Left?
        // To shift Image A Right visually, we must sample from the Left. So pA -= dx.
        // To shift Image B Left visually, we must sample from the Right. So pB += dx.

        point.pA.x = start.pA.x - dWorldX;
        point.pA.y = start.pA.y - dWorldY;

        point.pB.x = start.pB.x + dWorldX;
        point.pB.y = start.pB.y + dWorldY;

        // P_M stays constant in warp mode (the pin stays on screen, the images slide underneath)
    }

    drawUI();
    requestRender(true); // true = low quality
}

function handleMouseUp(e) {
    if (state.isDragging) {
        state.isDragging = false;
        state.dragIndex = -1;
        state.dragStartPoint = null;
        saveFullState();
        requestRender(false); // Full quality render
    }
}

/**
 * Rendering Logic (IDW)
 */
function requestRender(lowQuality = false) {
    if (state.renderPending) return;
    state.renderPending = true;
    requestAnimationFrame(() => {
        renderIDW(lowQuality);
        drawUI();
        state.renderPending = false;
    });
}

function renderIDW(lowQuality) {
    const { width, height, ctxMain, imgFront, imgBack, controlPoints, opacity, view } = state;

    // Clear
    ctxMain.fillStyle = '#000';
    ctxMain.fillRect(0, 0, width, height);

    const hasImg = imgFront || imgBack;
    if (!hasImg) return;

    // If no control points, just draw blended images (Base Alignment)
    // We must respect the view transform
    if (controlPoints.length === 0) {
        ctxMain.save();
        ctxMain.translate(view.x, view.y);
        ctxMain.scale(view.scale, view.scale);

        ctxMain.globalAlpha = 1.0;
        if (imgBack) {
            ctxMain.drawImage(imgBack, 0, 0);
        }
        if (imgFront) {
            ctxMain.globalAlpha = opacity;
            ctxMain.drawImage(imgFront, 0, 0);
        }
        ctxMain.restore();
        return;
    }

    // IDW Rendering
    // We render the viewport (Screen) to the buffer.
    const qScale = lowQuality ? 0.25 : 1.0;
    const renderW = Math.floor(width * qScale);
    const renderH = Math.floor(height * qScale);

    // We need ImageData to manipulate pixels
    const outputData = ctxMain.createImageData(renderW, renderH);
    const buf = outputData.data;

    // Helper buffers for images (read-only)
    let dataA = null, dataB = null;
    let wA = 0, hA = 0, wB = 0, hB = 0;

    // We need to get pixel data from images. 
    // Note: This is slow if done every frame for large images. 
    // Ideally we cache these `Uint8ClampedArrays`.
    // For this implementation, we'll do it on demand but cached in state would be better.
    // To keep it simple & robust: draw to offscreen canvas and get data.

    const getImgData = (img) => {
        if (!img) return null;
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height);
    };

    // Cache check could be here, but let's just do it.
    // Warning: Heavy operation on 4k images.
    const idA = state._cacheA || (state.imgFront ? getImgData(state.imgFront) : null);
    const idB = state._cacheB || (state.imgBack ? getImgData(state.imgBack) : null);
    // Cache simple mechanism
    if (state.imgFront && !state._cacheA) state._cacheA = idA;
    if (state.imgBack && !state._cacheB) state._cacheB = idB;

    if (idA) { dataA = idA.data; wA = idA.width; hA = idA.height; }
    if (idB) { dataB = idB.data; wB = idB.width; hB = idB.height; }

    // Pre-calculate Translation Vectors T_Ai, T_Bi for all points
    // T_Ai = P_Ai - P_Mi
    const vectors = controlPoints.map(cp => ({
        TAx: cp.pA.x - cp.pM.x,
        TAy: cp.pA.y - cp.pM.y,
        TBx: cp.pB.x - cp.pM.x,
        TBy: cp.pB.y - cp.pM.y,
        Mx: cp.pM.x,
        My: cp.pM.y
    }));

    const eps = 1e-6;

    // Iterate pixels
    for (let y = 0; y < renderH; y++) {
        for (let x = 0; x < renderW; x++) {
            // Map Screen Pixel -> World Coordinate
            const sx = x / qScale;
            const sy = y / qScale;

            // Inverse View Transform: World = (Screen - Pan) / Scale
            const rx = (sx - view.x) / view.scale;
            const ry = (sy - view.y) / view.scale;

            let sumW = 0;
            let sumWAx = 0, sumWAy = 0;
            let sumWBx = 0, sumWBy = 0;

            // Calculate IDW
            // Optimization: If distant from all points, weights are small, but we must sum all.
            for (let i = 0; i < vectors.length; i++) {
                const v = vectors[i];
                const distSq = (rx - v.Mx) ** 2 + (ry - v.My) ** 2;
                const w = 1 / (distSq + eps);

                sumW += w;
                sumWAx += w * v.TAx;
                sumWAy += w * v.TAy;
                sumWBx += w * v.TBx;
                sumWBy += w * v.TBy;
            }

            const offAx = sumWAx / sumW;
            const offAy = sumWAy / sumW;
            const offBx = sumWBx / sumW;
            const offBy = sumWBy / sumW;

            const srcAx = Math.floor(rx + offAx);
            const srcAy = Math.floor(ry + offAy);
            const srcBx = Math.floor(rx + offBx);
            const srcBy = Math.floor(ry + offBy);

            // Sample A
            let rA = 0, gA = 0, bA = 0, aA = 0;
            if (dataA && srcAx >= 0 && srcAx < wA && srcAy >= 0 && srcAy < hA) {
                const idx = (srcAy * wA + srcAx) * 4;
                rA = dataA[idx];
                gA = dataA[idx + 1];
                bA = dataA[idx + 2];
                aA = 255; // Ignore source alpha for simplicity or read it
            }

            // Sample B
            let rB = 0, gB = 0, bB = 0, aB = 0;
            if (dataB && srcBx >= 0 && srcBx < wB && srcBy >= 0 && srcBy < hB) {
                const idx = (srcBy * wB + srcBx) * 4;
                rB = dataB[idx];
                gB = dataB[idx + 1];
                bB = dataB[idx + 2];
                aB = 255;
            }

            // Blend
            // Out = A * opacity + B * (1 - opacity)
            const idxOut = (y * renderW + x) * 4;

            // If only one image exists
            if (!dataA) { rA = 0; gA = 0; bA = 0; }
            if (!dataB) { rB = 0; gB = 0; bB = 0; }

            // Simple linear blend
            const blend = opacity;

            buf[idxOut] = rA * blend + rB * (1 - blend);
            buf[idxOut + 1] = gA * blend + gB * (1 - blend);
            buf[idxOut + 2] = bA * blend + bB * (1 - blend);
            buf[idxOut + 3] = 255;
        }
    }

    // Put data to temp canvas to scale up if needed
    if (lowQuality) {
        const tempC = document.createElement('canvas');
        tempC.width = renderW;
        tempC.height = renderH;
        const tCtx = tempC.getContext('2d');
        tCtx.putImageData(outputData, 0, 0);

        ctxMain.imageSmoothingEnabled = false; // Pixelated preview
        ctxMain.drawImage(tempC, 0, 0, width, height);
    } else {
        ctxMain.putImageData(outputData, 0, 0);
    }
}

function drawUI() {
    const { ctxUI, width, height, controlPoints, dragIndex, isDragging } = state;

    ctxUI.clearRect(0, 0, width, height);

    // Draw vectors/connectors?
    // The README implies we just see points. 
    // But maybe visualizing the distortion vectors is helpful?
    // For now, standard crosshairs.

    controlPoints.forEach((cp, i) => {
        const screenP = worldToScreen(cp.pM.x, cp.pM.y);
        const x = screenP.x;
        const y = screenP.y;

        ctxUI.beginPath();
        ctxUI.strokeStyle = (i === state.selectedIndex) ? '#00ff00' : '#ff0000';
        ctxUI.lineWidth = 2;

        // Circle
        ctxUI.arc(x, y, 6, 0, Math.PI * 2);
        ctxUI.stroke();

        // Crosshair
        ctxUI.beginPath();
        ctxUI.moveTo(x - 10, y);
        ctxUI.lineTo(x + 10, y);
        ctxUI.moveTo(x, y - 10);
        ctxUI.lineTo(x, y + 10);
        ctxUI.stroke();

        // ID Label
        ctxUI.fillStyle = 'white';
        ctxUI.font = '10px monospace';
        ctxUI.fillText(i + 1, x + 8, y - 8);
    });

    // Update Annotation positions
    const layer = document.getElementById('annotations-layer');
    const children = layer.children;
    for (let div of children) {
        if (div.dataset.worldX) {
            const wx = parseFloat(div.dataset.worldX);
            const wy = parseFloat(div.dataset.worldY);
            const sp = worldToScreen(wx, wy);
            div.style.left = sp.x + 'px';
            div.style.top = sp.y + 'px';
        }
    }
}

/**
 * Annotations
 */
function addAnnotation() {
    const id = 'note-' + Date.now();
    const layer = document.getElementById('annotations-layer');

    // Default to center of view in World Space
    const centerW = screenToWorld(state.width / 2, state.height / 2);

    const div = document.createElement('div');
    div.className = 'annotation';

    // Store world coords
    div.dataset.worldX = centerW.x;
    div.dataset.worldY = centerW.y;

    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'Label';

    div.appendChild(input);
    layer.appendChild(div);

    // Make draggable
    let isDown = false;
    let offX, offY;

    input.addEventListener('mousedown', (e) => {
        // Stop propagation so we don't trigger board dragging
        e.stopPropagation();
    });

    div.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        isDown = true;
        offX = e.clientX - div.offsetLeft;
        offY = e.clientY - div.offsetTop;

        // Bring to front
        layer.appendChild(div);
    });

    window.addEventListener('mouseup', () => {
        isDown = false;
    });

    window.addEventListener('mousemove', (e) => {
        if (!isDown) return;
        e.preventDefault();
        const sx = e.clientX - offX;
        const sy = e.clientY - offY;

        // Update Screen
        div.style.left = sx + 'px';
        div.style.top = sy + 'px';

        // Update World
        const w = screenToWorld(sx, sy);
        div.dataset.worldX = w.x;
        div.dataset.worldY = w.y;
    });

    drawUI(); // Position initially
}

// Boot
init();