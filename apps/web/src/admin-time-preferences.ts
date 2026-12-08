import { createContext, useContext } from 'react'
import { AUTO_TIME_PREFERENCES, type TimePreferences } from './time-preferences.ts'

export const AdminTimePreferences = createContext({
  ...AUTO_TIME_PREFERENCES,
  update: (_preferences: TimePreferences) => {},
})

export function useAdminTimePreferences() {
  return useContext(AdminTimePreferences)
}
