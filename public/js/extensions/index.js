import { DrawToolExtension } from './DrawToolExtension.js';
import { ExportDataExtension } from './ExportDataExtension.js';
import { ScreenshotExtension } from './ScreenshotExtension.js';
import { SummaryChartExtension } from './SummaryChartExtension.js';
import { TransformExtension } from './TransformExtension.js';

export function registerCustomExtensions() {
  const manager = window.Autodesk?.Viewing?.theExtensionManager;
  if (!manager) return;

  const entries = [
    ['Classic.SummaryChart', SummaryChartExtension],
    ['Classic.ExportData', ExportDataExtension],
    ['Classic.Screenshot', ScreenshotExtension],
    ['Classic.Transform', TransformExtension],
    ['Classic.DrawTool', DrawToolExtension],
  ];

  for (const [id, ctor] of entries) {
    try {
      manager.registerExtension(id, ctor);
    } catch {
      // Already registered in current Viewing runtime
    }
  }
}
