@echo off
title Pi Hub - fix an Android Pi's SSH key
powershell -NoProfile -ExecutionPolicy Bypass -Command "iwr -useb https://raw.githubusercontent.com/KRAN-K/PiHub/main/install/pihub-android-keyfix.ps1 | iex"
