@echo off
chcp 65001 >nul
powershell -NoProfile -WindowStyle Hidden -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('App Actualizable, version 1.3.0. Esta es la ultima version.','App Actualizable','OK','Information')"
