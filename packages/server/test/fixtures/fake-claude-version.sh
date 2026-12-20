#!/bin/sh
# probe（claude --version）の代わり。本物の claude を test から起こさない為に、daemon の設定の session.claude へ明示する。
echo "0.0.0 (fake)"
