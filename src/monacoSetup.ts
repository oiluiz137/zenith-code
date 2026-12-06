// Carrega o Monaco (editor do VS Code) com os trabalhadores empacotados localmente: funciona sem internet.
import * as monaco from "monaco-editor";
import { javascriptDefaults, typescriptDefaults } from "monaco-editor/languages/features/typescript/register";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/languages/features/json/json.worker.js?worker";
import CssWorker from "monaco-editor/languages/features/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/languages/features/html/html.worker.js?worker";
import TsWorker from "monaco-editor/languages/features/typescript/ts.worker.js?worker";

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id: string, label: string): Worker {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};

// Um arquivo aberto sozinho não enxerga o resto do projeto: a checagem de tipos geraria erros falsos.
// Mantém só os erros de sintaxe.
const noTypes = { noSemanticValidation: true, noSyntaxValidation: false, noSuggestionDiagnostics: true };
typescriptDefaults.setDiagnosticsOptions(noTypes);
javascriptDefaults.setDiagnosticsOptions(noTypes);

monaco.editor.defineTheme("zenith-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: { "editor.background": "#262624", "editorGutter.background": "#262624", "editor.lineHighlightBackground": "#2f2f2d", "editorLineNumber.foreground": "#6f6c66", "editor.selectionBackground": "#4a4a46" },
});
monaco.editor.defineTheme("zenith-light", { base: "vs", inherit: true, rules: [], colors: { "editor.background": "#faf9f5", "editorGutter.background": "#faf9f5" } });

export { monaco };
