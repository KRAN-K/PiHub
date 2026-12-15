@echo off
title Pi Hub - set up an Android Pi
powershell -NoProfile -ExecutionPolicy Bypass -Command "iwr -useb https://raw.githubusercontent.com/KRAN-K/PiHub/main/install/pihub-android-kit.ps1 | iex"
