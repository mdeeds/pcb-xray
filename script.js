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

    // Control Points: { pA: {x,y}, pB: {x,y}, pM: {x,y} }
    // pA: coord in Front Image, pB: coord in Back Image, pM: coord on Screen
    controlPoints: [],

    opacity: 0.5,

    // Interaction
    isDragging: false,
    dragIndex: -1,
    dragMode: null, // 'move' (moving pM) or 'warp' (adjusting pA/pB relative to pM)
    dragStartMouse: { x: 0, y: 0 },
    dragStartPoint: null, // Snapshot of point data at drag start

    annotations: [], // { id, x, y, text }

    renderPending: false,
    lowResPreview: true // Use lower resolution during interaction
};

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

    // We attach listeners to the UI canvas which sits on top, but pointer-events: none in CSS
    // means we attach to container or handle it manually. 
    // Let's attach to the container to capture events.
    container.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    // Initial Render
    resizeCanvas(800, 600);
    drawUI();
}

/**
 * Image Handling
 */
function handleImageUpload(e, type) {
    const file = e.target.files[0];
    if (!file) return;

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

            // Resize workspace to fit first loaded image
            if (!state.imgFront && state.imgBack) resizeCanvas(state.imgBack.width, state.imgBack.height);
            if (state.imgFront && !state.imgBack) resizeCanvas(state.imgFront.width, state.imgFront.height);
            if (state.imgFront && state.imgBack) {
                // If both loaded, maybe resize to max
                const w = Math.max(state.imgFront.width, state.imgBack.width);
                const h = Math.max(state.imgFront.height, state.imgBack.height);
                resizeCanvas(w, h);
            }

            requestRender();
        };
        img.src = event.target.result;
    };
    reader.readAsDataURL(file);
}

function resizeCanvas(w, h) {
    state.width = w;
    state.height = h;
    state.canvasMain.width = w;
    state.canvasMain.height = h;
    state.canvasUI.width = w;
    state.canvasUI.height = h;

    const container = document.getElementById('canvas-container');
    container.style.width = w + 'px';
    container.style.height = h + 'px';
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

function handleMouseDown(e) {
    const pos = getMousePos(e);

    // Check for existing points
    const hitDist = 10;
    let hitIndex = -1;

    for (let i = 0; i < state.controlPoints.length; i++) {
        const cp = state.controlPoints[i];
        const dx = cp.pM.x - pos.x;
        const dy = cp.pM.y - pos.y;
        if (Math.sqrt(dx * dx + dy * dy) < hitDist) {
            hitIndex = i;
            break;
        }
    }

    if (e.shiftKey) {
        // Add new point
        const newPoint = {
            pM: { ...pos },
            pA: { ...pos }, // Initially maps 1:1
            pB: { ...pos }
        };
        state.controlPoints.push(newPoint);
        state.dragIndex = state.controlPoints.length - 1;
        state.isDragging = true;
        state.dragMode = 'move'; // Dragging newly created point moves it
        state.dragStartMouse = pos;
        drawUI();
        requestRender();
        return;
    }

    if (hitIndex !== -1) {
        state.isDragging = true;
        state.dragIndex = hitIndex;
        state.dragStartMouse = pos;

        // Ctrl click = Warp mode (adjust A/B relative to M)
        // Normal click = Move mode (move M, A, and B together)
        state.dragMode = e.ctrlKey ? 'warp' : 'move';

        // Deep copy for drag start state
        state.dragStartPoint = JSON.parse(JSON.stringify(state.controlPoints[hitIndex]));
    }
}

function handleMouseMove(e) {
    if (!state.isDragging) return;

    const pos = getMousePos(e);
    const dx = pos.x - state.dragStartMouse.x;
    const dy = pos.y - state.dragStartMouse.y;
    const point = state.controlPoints[state.dragIndex];
    const start = state.dragStartPoint;

    if (state.dragMode === 'move') {
        // Move everything: Screen point and Source points
        // This basically moves the pin without changing the warping
        point.pM.x = start.pM.x + dx;
        point.pM.y = start.pM.y + dy;
        // Assuming if we move the screen point, we probably want to update the source linkage 
        // to match the new screen location if we haven't warped yet.
        // But if we have warped, we preserve the offset.
        // T_A = P_A - P_M. If we move P_M and P_A by same amount, T_A constant.
        point.pA.x = start.pA.x + dx;
        point.pA.y = start.pA.y + dy;
        point.pB.x = start.pB.x + dx;
        point.pB.y = start.pB.y + dy;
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

        point.pA.x = start.pA.x - dx;
        point.pA.y = start.pA.y - dy;

        point.pB.x = start.pB.x + dx;
        point.pB.y = start.pB.y + dy;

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
    const { width, height, ctxMain, imgFront, imgBack, controlPoints, opacity } = state;

    // Clear
    ctxMain.fillStyle = '#000';
    ctxMain.fillRect(0, 0, width, height);

    if (!imgFront && !imgBack) return;

    // If no control points, just draw blended images (Base Alignment)
    if (controlPoints.length === 0) {
        ctxMain.globalAlpha = 1.0;
        if (imgBack) {
            ctxMain.drawImage(imgBack, 0, 0);
        }
        if (imgFront) {
            ctxMain.globalAlpha = 1.0 - opacity; // If opacity is "Back layer visibility" or "Blend"? 
            // README: "Opacity Blending... blend between top and bottom".
            // Usually Opacity 0 = Front, 1 = Back. Or vice versa.
            // Let's assume Opacity value is alpha of Top image (Front).
            // Actually usually sliders are "Mix".
            // Let's do: Back is base. Front is drawn on top with alpha.
            // If opacity = 0.5, front is 0.5.
            ctxMain.globalAlpha = opacity;
            ctxMain.drawImage(imgFront, 0, 0);
        }
        return;
    }

    // IDW Rendering
    // Performance optimization: Render at lower resolution if dragging
    const scale = lowQuality ? 0.25 : 1.0;
    const renderW = Math.floor(width * scale);
    const renderH = Math.floor(height * scale);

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
            // Real coordinates
            const rx = x / scale;
            const ry = y / scale;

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
        const x = cp.pM.x;
        const y = cp.pM.y;

        ctxUI.beginPath();
        ctxUI.strokeStyle = (i === dragIndex) ? '#00ff00' : '#ff0000';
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
}

/**
 * Annotations
 */
function addAnnotation() {
    const id = 'note-' + Date.now();
    const layer = document.getElementById('annotations-layer');

    const div = document.createElement('div');
    div.className = 'annotation';
    div.style.left = (state.width / 2) + 'px';
    div.style.top = (state.height / 2) + 'px';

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
        div.style.left = (e.clientX - offX) + 'px';
        div.style.top = (e.clientY - offY) + 'px';
    });
}

// Boot
init();