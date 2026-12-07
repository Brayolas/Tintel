import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import './index.css';
import App from './App';
import type { CustomThemeConfig } from './types/tintel';
import {
  applyThemeCssVariables,
  DEFAULT_CUSTOM_THEME,
  normalizeAppTheme,
} from './utils/themeStyles';

try {
  const savedTheme = normalizeAppTheme(localStorage.getItem('tintel_app_theme'));
  let savedCustom: CustomThemeConfig = DEFAULT_CUSTOM_THEME;
  const rawCustom = localStorage.getItem('tintel_custom_theme_config');
  if (rawCustom) {
    savedCustom = { ...DEFAULT_CUSTOM_THEME, ...JSON.parse(rawCustom) };
  }
  applyThemeCssVariables(savedTheme, savedCustom, false);
} catch {
  applyThemeCssVariables('dark', DEFAULT_CUSTOM_THEME, false);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
