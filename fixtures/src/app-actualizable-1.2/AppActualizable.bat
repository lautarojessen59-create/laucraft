@echo off
chcp 65001 >nul
powershell -NoProfile -WindowStyle Hidden -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('App Actualizable, version 1.2.0. Esta es la version mas reciente.','App Actualizable','OK','Information')"
