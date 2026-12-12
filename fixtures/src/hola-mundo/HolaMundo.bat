@echo off
chcp 65001 >nul
powershell -NoProfile -WindowStyle Hidden -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('Hola desde Laucraft. Si ves este mensaje, la instalacion y la apertura funcionan.','Hola Mundo','OK','Information')"
