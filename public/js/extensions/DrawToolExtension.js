const BOX_ICON = `<svg viewBox="0 0 24 24"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`;
const SPHERE_ICON = `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8"/><path d="M3.6 15h16.8"/></svg>`;
const CLEAR_ICON = `<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;

const BOX_TOOL = 'Classic.BoxDrawTool';
const SPHERE_TOOL = 'Classic.SphereDrawTool';
const OVERLAY = 'Classic.DrawOverlay';

class ShapeDrawTool extends window.Autodesk.Viewing.ToolInterface {
  constructor(viewer) {
    super();
    this.viewer = viewer;
    this.names = [BOX_TOOL, SPHERE_TOOL];
    this.state = '';
    this.mode = 'box';
    this.bypassed = false;
    this.meshes = [];
    this.currentMesh = null;
  }

  getNames() {
    return this.names;
  }

  getPriority() {
    return 5;
  }

  activate(name) {
    this.mode = name === BOX_TOOL ? 'box' : 'sphere';
    this.state = '';
  }

  deactivate() {
    this.state = '';
  }

  clearShapes() {
    for (const mesh of this.meshes) {
      this.viewer.impl.removeOverlay(OVERLAY, mesh);
    }
    this.meshes = [];
    this.currentMesh = null;
    this.viewer.impl.invalidate(true, true, true);
  }

  handleButtonDown(event, button) {
    if (button === 0 && this.state === '') {
      const THREE = window.THREE;
      const rawGeo =
        this.mode === 'box'
          ? new THREE.BoxGeometry(1, 1, 1)
          : new THREE.SphereGeometry(0.5, 18, 18);
      const geometry = rawGeo.isBufferGeometry ? rawGeo : new THREE.BufferGeometry().fromGeometry(rawGeo);
      const material = new THREE.MeshPhongMaterial({
        color: this.mode === 'box' ? 0x10b981 : 0x0696d7,
        transparent: true,
        opacity: 0.72,
      });

      this.currentMesh = new THREE.Mesh(geometry, material);
      this.meshes.push(this.currentMesh);
      this.viewer.impl.addOverlay(OVERLAY, this.currentMesh);

      const hit = this.viewer.impl.intersectGround(event.clientX, event.clientY);
      if (!hit) return false;
      this.corner1 = hit;
      this.corner2 = hit.clone ? hit.clone() : { ...hit };
      this.height = 0.2;
      this._updateMesh();
      this.state = 'xy';
      return true;
    }
    this.bypassed = true;
    return false;
  }

  handleButtonUp(event, button) {
    if (button === 0 && this.state === 'xy') {
      const hit = this.viewer.impl.intersectGround(event.clientX, event.clientY);
      if (hit) this.corner2 = hit;
      this._updateMesh();
      this.state = 'z';
      this.lastClientY = event.clientY;
      return true;
    }
    this.bypassed = false;
    return false;
  }

  handleMouseMove(event) {
    if (!this.bypassed && this.state === 'xy') {
      const hit = this.viewer.impl.intersectGround(event.clientX, event.clientY);
      if (hit) {
        this.corner2 = hit;
        this._updateMesh();
      }
      return true;
    }
    if (!this.bypassed && this.state === 'z') {
      this.height = Math.max(0.1, (this.lastClientY - event.clientY) * 0.1);
      this._updateMesh();
      return true;
    }
    return false;
  }

  handleSingleClick(_event, button) {
    if (button === 0 && this.state === 'z') {
      this.state = '';
      return true;
    }
    return false;
  }

  _updateMesh() {
    if (!this.currentMesh || !this.corner1 || !this.corner2) return;
    const minX = Math.min(this.corner1.x, this.corner2.x);
    const maxX = Math.max(this.corner1.x, this.corner2.x);
    const minY = Math.min(this.corner1.y, this.corner2.y);
    const maxY = Math.max(this.corner1.y, this.corner2.y);

    this.currentMesh.position.set(
      minX + 0.5 * (maxX - minX),
      minY + 0.5 * (maxY - minY),
      this.corner1.z + 0.5 * this.height
    );
    this.currentMesh.scale.set(
      Math.max(0.05, maxX - minX),
      Math.max(0.05, maxY - minY),
      Math.max(0.05, this.height)
    );
    this.viewer.impl.invalidate(true, true, true);
  }
}

export class DrawToolExtension extends window.Autodesk.Viewing.Extension {
  constructor(viewer, options) {
    super(viewer, options);
    this.tool = null;
    this._group = null;
    this._boxBtn = null;
    this._sphereBtn = null;
    this._clearBtn = null;
  }

  load() {
    this.tool = new ShapeDrawTool(this.viewer);
    this.viewer.toolController.registerTool(this.tool);
    this.viewer.impl.createOverlayScene(OVERLAY);
    return true;
  }

  unload() {
    if (this.tool) {
      this.tool.clearShapes();
      this.viewer.toolController.deactivateTool(BOX_TOOL);
      this.viewer.toolController.deactivateTool(SPHERE_TOOL);
      this.viewer.toolController.deregisterTool(this.tool);
    }
    this.viewer.impl.removeOverlayScene(OVERLAY);
    if (this._group) {
      if (this._boxBtn) this._group.removeControl(this._boxBtn);
      if (this._sphereBtn) this._group.removeControl(this._sphereBtn);
      if (this._clearBtn) this._group.removeControl(this._clearBtn);
      if (this._group.getNumberOfControls() === 0) {
        this.viewer.toolbar.removeControl(this._group);
      }
    }
    return true;
  }

  onToolbarCreated() {
    this._group = this.viewer.toolbar.getControl('classicExtensionsToolbar');
    if (!this._group) {
      this._group = new window.Autodesk.Viewing.UI.ControlGroup('classicExtensionsToolbar');
      this.viewer.toolbar.addControl(this._group);
    }

    const ctrl = this.viewer.toolController;
    const { ACTIVE, INACTIVE } = window.Autodesk.Viewing.UI.Button.State;

    this._boxBtn = new window.Autodesk.Viewing.UI.Button('classicBoxDrawBtn');
    this._boxBtn.setToolTip('Draw 3D Box Volume');
    this._boxBtn.icon.classList.add('aps-ext-icon');
    this._boxBtn.icon.innerHTML = BOX_ICON;
    this._boxBtn.onClick = () => {
      if (ctrl.isToolActivated(BOX_TOOL)) {
        ctrl.deactivateTool(BOX_TOOL);
        this._boxBtn.setState(INACTIVE);
      } else {
        ctrl.deactivateTool(SPHERE_TOOL);
        ctrl.activateTool(BOX_TOOL);
        this._sphereBtn.setState(INACTIVE);
        this._boxBtn.setState(ACTIVE);
      }
    };

    this._sphereBtn = new window.Autodesk.Viewing.UI.Button('classicSphereDrawBtn');
    this._sphereBtn.setToolTip('Draw 3D Sphere Volume');
    this._sphereBtn.icon.classList.add('aps-ext-icon');
    this._sphereBtn.icon.innerHTML = SPHERE_ICON;
    this._sphereBtn.onClick = () => {
      if (ctrl.isToolActivated(SPHERE_TOOL)) {
        ctrl.deactivateTool(SPHERE_TOOL);
        this._sphereBtn.setState(INACTIVE);
      } else {
        ctrl.deactivateTool(BOX_TOOL);
        ctrl.activateTool(SPHERE_TOOL);
        this._boxBtn.setState(INACTIVE);
        this._sphereBtn.setState(ACTIVE);
      }
    };

    this._clearBtn = new window.Autodesk.Viewing.UI.Button('classicClearDrawBtn');
    this._clearBtn.setToolTip('Clear Drawn Shapes');
    this._clearBtn.icon.classList.add('aps-ext-icon');
    this._clearBtn.icon.innerHTML = CLEAR_ICON;
    this._clearBtn.onClick = () => this.tool?.clearShapes();

    this._group.addControl(this._boxBtn);
    this._group.addControl(this._sphereBtn);
    this._group.addControl(this._clearBtn);
  }
}
