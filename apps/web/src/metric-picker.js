export function renderMetricPicker(metrics) {
  return `<form>${metrics
    .map((metric) => `<label><input type="checkbox" name="metric" value="${metric.name}"${metric.selected ? ' checked' : ''}>${metric.name}</label>`)
    .join('')}</form>`;
}
