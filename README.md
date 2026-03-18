# PCB X-Ray Aligner

## Overview

PCB X-Ray Aligner is a web-based JavaScript application designed for hardware reverse engineering and repair. It allows a user to superimpose photographs of the front and back of a printed circuit board (PCB) to simultaneously view traces, vias, and components.

Because photographs of PCBs often suffer from slight perspective shifts, imperfect camera angles, and spherical lens distortion, simply overlapping the images is rarely sufficient. This tool implements a custom spatial warping algorithm (Inverse Distance Weighting) driven by user-defined control points, allowing for precise, localized alignment of the two sides.

## Features

*   **Automatic Horizontal Flip:** The "back" image is automatically flipped horizontally to mirror the front image, matching the physical vias and through-holes.

*   **Opacity Blending:** A slider dynamically adjusts the alpha blend between the top and bottom images to easily trace signals through the board.

*   **Text Annotations:** A persistent, high-resolution vector overlay for labeling IC pins, power rails, and custom notes.

*   **Mesh-Free Localized Warping:** Ctrl-click and drag control points to warp specific regions of the board into alignment without affecting distant, already-aligned regions.

## User Interface (UI) Workflow

1.  **Load Images:** The user uploads front.jpg and back.jpg.

2.  **Base Alignment:** The user adjusts a global opacity slider to see both images. Global translation/rotation can be applied to get a rough fit.

3.  **Placing Control Points:** The user Shift-clicks to drop a new control point. This creates a linked pair of coordinates: one on Image A and one on Image B.

4.  **Warping:** The user Ctrl-clicks and drags a control point. Dragging moves the points in opposite directions relative to their rendered center, pulling the local regions of both images into perfect alignment.

5.  **Annotating:** The user clicks an "Add Text" button to drop labels onto an overlay canvas that remains pinned to the visual representation of the board.

## Mathematical Model: Inverse Distance Weighting (IDW)

To handle the localized warping without introducing gaps or "holes" into the rendered image, the application uses Inverse Mapping combined with an Inverse Distance Weighting (IDW) algorithm based on Shepard's method.

### 1. Control Point Definitions

Let a control point pair denote a specific physical feature on the board (e.g., a specific via).

*   $P_A$: The 2D coordinate of the feature on the source Image A.

*   $P_B$: The 2D coordinate of the same feature on the source Image B.

*   $P_M$: The midpoint where the user sees the control point rendered on the screen.

$$P_M = \frac{P_A + P_B}{2}$$

For every control point $i$, we define a translation vector required to map the screen midpoint back to the original source pixels:

*   Translation to Image A: $\vec{T}_{Ai} = P_{Ai} - P_{Mi}$

*   Translation to Image B: $\vec{T}_{Bi} = P_{Bi} - P_{Mi}$

### 2. The Weight Function

When calculating the color of a specific pixel on the output screen, we determine how much influence each control point has on that pixel based on its distance.

For a given screen pixel at coordinate $\vec{X}$, the scalar distance $R_i$ to a control point's midpoint $P_{Mi}$ is calculated. The weight $W_i$ of that control point is inversely proportional to the square of the distance:

$$W_i = \frac{1}{R_i^2 + \epsilon}$$

**Note:** A small constant $\epsilon = 10^{-6}$ is added to the denominator to prevent a division-by-zero error (singularity) when the screen pixel exactly overlaps a control point.

### 3. Inverse Mapping Calculation

To render the final output, the application iterates through every pixel coordinate $\vec{X}$ on the destination canvas.

It calculates a weighted average of all translation vectors from all $n$ control points to find the exact fractional pixel coordinate to sample from the source images.

To find the source pixel in Image A ($\vec{X}_A$):

$$\vec{X}_A = \vec{X} + \frac{\sum_{i=1}^{n} (W_i \cdot \vec{T}_{Ai})}{\sum_{i=1}^{n} W_i}$$

To find the source pixel in Image B ($\vec{X}_B$):

$$\vec{X}_B = \vec{X} + \frac{\sum_{i=1}^{n} (W_i \cdot \vec{T}_{Bi})}{\sum_{i=1}^{n} W_i}$$

The application then samples the color values from $\vec{X}_A$ and $\vec{X}_B$ (using bilinear interpolation for sub-pixel accuracy) and blends them onto the screen at $\vec{X}$ according to the user's opacity slider.