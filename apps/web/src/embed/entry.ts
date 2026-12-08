import { setWidgetScriptSource } from './language.ts'
import { setWidgetThemeDefaults } from './theme.ts'
import { install } from './widget.ts'

const script = document.currentScript
setWidgetScriptSource(script instanceof HTMLScriptElement ? script.src : undefined)
setWidgetThemeDefaults(script instanceof HTMLScriptElement ? script : undefined)
install()
