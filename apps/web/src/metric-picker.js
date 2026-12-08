import { escapeHtml } from './escape.js';

export function renderMetricPicker(metrics) {
  return `<form>${metrics
    .map((metric) => {
      const safeName = escapeHtml(metric.name);
      return `<label><input type="checkbox" name="metric" value="${safeName}"${metric.selected ? ' checked' : ''}>${safeName}</label>`;
    })
    .join('')}</form>`;
}
