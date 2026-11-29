const MOVE_ICON = `<svg viewBox="0 0 24 24"><polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/></svg>`;
const RESET_ICON = `<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>`;

const TOOL_NAME = 'Classic.TransformTool';
const OVERLAY_SCENE = 'Classic.TransformOverlay';

class TransformTool extends window.Autodesk.Viewing.ToolInterface {
  constructor(viewer) {
    super();
    this.viewer = viewer;
    this.names = [TOOL_NAME];
    this._hitPoint = null;
    this._isDragging = false;
    this._transformControl = null;
    this._transformMesh = null;
    this._selectedProxies = {};
    this._modifiedFragIds = new Set();

    this._onTxChange = this._onTxChange.bind(this);
    this._onCameraChanged = this._onCameraChanged.bind(this);
    this._onItemSelected = this._onItemSelected.bind(this);
  }

  getNames() {
    return this.names;
  }

  getName() {
    return TOOL_NAME;
  }

  getPriority() {
    return 10;
  }

  activate() {
    const THREE = window.THREE;
    this.viewer.select([]);
    this.viewer.impl.createOverlayScene(OVERLAY_SCENE);

    this._transformControl = new THREE.TransformControls(
      this.viewer.impl.camera,
      this.viewer.impl.canvas,
      'translate'
    );

    const bbox = this.viewer.model?.getBoundingBox();
    if (bbox) {
      this._transformControl.setSize(bbox.getBoundingSphere().radius * 3.5);
    }
    this._transformControl.visible = false;
    this.viewer.impl.addOverlay(OVERLAY_SCENE, this._transformControl);

    const material = new THREE.MeshBasicMaterial({ color: 0x0696d7 });
    this._transformMesh = new THREE.Mesh(new THREE.SphereGeometry(0.0001, 5, 5), material);
    this._transformMesh.position.set(0, 0, 0);
    this._transformControl.attach(this._transformMesh);

    this.viewer.addEventListener(window.Autodesk.Viewing.SELECTION_CHANGED_EVENT, this._onItemSelected);
    this.viewer.addEventListener(window.Autodesk.Viewing.CAMERA_CHANGE_EVENT, this._onCameraChanged);
  }

  deactivate() {
    if (this._transformControl) {
      this._transformControl.removeEventListener('change', this._onTxChange);
      this.viewer.impl.removeOverlay(OVERLAY_SCENE, this._transformControl);
      this._transformControl = null;
    }
    this.viewer.impl.removeOverlayScene(OVERLAY_SCENE);
    this.viewer.removeEventListener(window.Autodesk.Viewing.SELECTION_CHANGED_EVENT, this._onItemSelected);
    this.viewer.removeEventListener(window.Autodesk.Viewing.CAMERA_CHANGE_EVENT, this._onCameraChanged);
    this._selectedProxies = {};
  }

  resetAllTransforms() {
    if (!this.viewer?.model) return;
    for (const fragId of this._modifiedFragIds) {
      const proxy = this.viewer.impl.getFragmentProxy(this.viewer.model, fragId);
      if (proxy) {
        proxy.position.set(0, 0, 0);
        proxy.updateAnimTransform();
      }
    }
    this._modifiedFragIds.clear();
    if (this._transformControl) {
      this._transformControl.visible = false;
    }
    this.viewer.impl.sceneUpdated(true);
  }

  _onCameraChanged() {
    if (this._transformControl) {
      this._transformControl.update();
    }
  }

  _onTxChange() {
    for (const fragId of Object.keys(this._selectedProxies)) {
      const proxy = this._selectedProxies[fragId];
      proxy.position.set(
        this._transformMesh.position.x - proxy._offset.x,
        this._transformMesh.position.y - proxy._offset.y,
        this._transformMesh.position.z - proxy._offset.z
      );
      proxy.updateAnimTransform();
    }
    this.viewer.impl.sceneUpdated(true);
  }

  _onItemSelected(event) {
    this._selectedProxies = {};
    if (!event.fragIdsArray?.length || !this._transformControl) {
      this._hitPoint = null;
      if (this._transformControl) {
        this._transformControl.visible = false;
        this._transformControl.removeEventListener('change', this._onTxChange);
      }
      return;
    }

    if (this._hitPoint) {
      this._transformControl.visible = true;
      this._transformControl.setPosition(this._hitPoint);
      this._transformControl.addEventListener('change', this._onTxChange);

      for (const fragId of event.fragIdsArray) {
        const proxy = this.viewer.impl.getFragmentProxy(this.viewer.model, fragId);
        proxy.getAnimTransform();
        proxy._offset = {
          x: this._hitPoint.x - proxy.position.x,
          y: this._hitPoint.y - proxy.position.y,
          z: this._hitPoint.z - proxy.position.z,
        };
        this._selectedProxies[fragId] = proxy;
        this._modifiedFragIds.add(fragId);
      }
      this._hitPoint = null;
    }
  }

  handleButtonDown(event) {
    if (!this._transformControl) return false;
    const viewport = this.viewer.navigation.getScreenViewport();
    const nx = (event.clientX - viewport.left) / viewport.width;
    const ny = (event.clientY - viewport.top) / viewport.height;
    this._hitPoint = this.viewer.utilities.getHitPoint(nx, ny);
    this._isDragging = true;
    return Boolean(this._transformControl.onPointerDown(event));
  }

  handleButtonUp(event) {
    this._isDragging = false;
    return Boolean(this._transformControl?.onPointerUp(event));
  }

  handleMouseMove(event) {
    if (!this._transformControl) return false;
    if (this._isDragging) {
      return Boolean(this._transformControl.onPointerMove(event));
    }
    return Boolean(this._transformControl.onPointerHover(event));
  }
}

export class TransformExtension extends window.Autodesk.Viewing.Extension {
  constructor(viewer, options) {
    super(viewer, options);
    this._tool = null;
    this._active = false;
    this._group = null;
    this._moveBtn = null;
    this._resetBtn = null;
  }

  load() {
    this._tool = new TransformTool(this.viewer);
    this.viewer.toolController.registerTool(this._tool);
    return true;
  }

  unload() {
    if (this._tool) {
      this.viewer.toolController.deactivateTool(TOOL_NAME);
      this.viewer.toolController.deregisterTool(this._tool);
      this._tool = null;
    }
    if (this._group) {
      if (this._moveBtn) this._group.removeControl(this._moveBtn);
      if (this._resetBtn) this._group.removeControl(this._resetBtn);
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

    this._moveBtn = new window.Autodesk.Viewing.UI.Button('classicTransformBtn');
    this._moveBtn.setToolTip('Move Component Gizmo');
    this._moveBtn.icon.classList.add('aps-ext-icon');
    this._moveBtn.icon.innerHTML = MOVE_ICON;
    this._moveBtn.onClick = () => {
      this._active = !this._active;
      if (this._active) {
        this.viewer.toolController.activateTool(TOOL_NAME);
        this._moveBtn.setState(window.Autodesk.Viewing.UI.Button.State.ACTIVE);
      } else {
        this.viewer.toolController.deactivateTool(TOOL_NAME);
        this._moveBtn.setState(window.Autodesk.Viewing.UI.Button.State.INACTIVE);
      }
    };

    this._resetBtn = new window.Autodesk.Viewing.UI.Button('classicTransformResetBtn');
    this._resetBtn.setToolTip('Reset Moved Components');
    this._resetBtn.icon.classList.add('aps-ext-icon');
    this._resetBtn.icon.innerHTML = RESET_ICON;
    this._resetBtn.onClick = () => {
      this._tool?.resetAllTransforms();
    };

    this._group.addControl(this._moveBtn);
    this._group.addControl(this._resetBtn);
  }
}
