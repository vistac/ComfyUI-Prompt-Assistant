import os
import json
import csv
import tempfile
import shutil
import folder_paths

class ConfigManager:
    def __init__(self):
        # 外掛目錄
        self.dir_path = os.path.dirname(os.path.abspath(__file__))
        
        # 取得 ComfyUI 使用者目錄
        try:
            user_dir = folder_paths.get_user_directory()
            if user_dir and os.path.isdir(user_dir):
                # 使用 user/default/prompt-assistant 作為基礎目錄
                self.base_dir = os.path.join(user_dir, "default", "prompt-assistant")
                # self._log(f"使用使用者設定目錄: {self.base_dir}")
            else:
                # 退回到外掛目錄
                self.base_dir = self.dir_path
                self._log(f"退回到外掛設定目錄: {self.base_dir}")
        except Exception as e:
            # 異常處理，退回到外掛目錄
            self.base_dir = self.dir_path
            self._log(f"無法取得使用者目錄({str(e)})，使用外掛設定目錄")
        
        # 定義各個子目錄
        self.config_dir = os.path.join(self.base_dir, "config")
        self.rules_dir = os.path.join(self.base_dir, "rules")
        self.tags_dir = os.path.join(self.base_dir, "tags")
        
        # 確保目錄存在
        os.makedirs(self.config_dir, exist_ok=True)
        os.makedirs(self.rules_dir, exist_ok=True)
        os.makedirs(self.tags_dir, exist_ok=True)

        # 設定檔路徑（使用者設定和選擇）
        self.config_path = os.path.join(self.config_dir, "config.json")
        self.active_prompts_path = os.path.join(self.config_dir, "active_prompts.json")
        self.tags_user_path = os.path.join(self.config_dir, "tags_user.json")
        self.tags_selection_path = os.path.join(self.config_dir, "tags_selection.json")
        
        # 規則檔案路徑（規則定義和模板）
        self.system_prompts_path = os.path.join(self.rules_dir, "system_prompts.json")
        self.kontext_presets_path = os.path.join(self.rules_dir, "kontext_presets.json")

        # ---模板目錄（外掛內建）---
        self.templates_dir = os.path.join(self.dir_path, "config")
        
        # 儲存模板版本號（用於版本比對）
        self._template_versions = {}

        # ---載入預設設定（從模板檔案）---
        self.default_config = self._load_template("config", {"version": "2.0", "model_services": []})
        self.default_system_prompts = self._load_template("system_prompts", {})
        self.default_kontext_presets = self._load_template("kontext_presets", {})
        
        # ---簡單預設設定（無需模板，直接定義）---
        self.default_active_prompts = {
            "expand": "expand_扩写-通用",
            "vision_zh": "vision_zh_图像描述-Tag风格",
            "vision_en": "vision_en_Detail_Caption"
        }
        self.default_user_tags = {"favorites": []}
        
        # 預設標籤選擇
        self.default_tags_selection = {"selected_file": "用户标签.csv"}



        # 執行資料遷移和設定檔初始化
        # migration_tool 統一處理：確保檔案存在 -> CSV標籤遷移 -> 舊版遷移 -> 增量更新
        self._run_migrations()

        # 驗證並修復啟用提示詞（靜默模式，僅異常時修復）
        self.validate_and_fix_active_prompts()

        # 驗證並修復模型引數設定
        self.validate_and_fix_model_params()

        # 移除舊百度翻譯設定，必要時遷移到第一個可用 LLM
        self.validate_and_fix_translate_service()

    # --- 資料遷移 ---
    def _run_migrations(self):
        """
        執行資料遷移（按需呼叫，不影響效能）
        僅在需要時才匯入和執行遷移工具
        """
        try:
            from .utils.migration_tool import run_migrations
            
            # 準備預設設定資料用於增量更新
            default_configs = {
                'config': self.default_config,
                'system_prompts': self.default_system_prompts,
                'active_prompts': self.default_active_prompts,
                'tags_user': self.default_user_tags,
                'kontext_presets': self.default_kontext_presets
            }
            
            # 執行遷移
            results = run_migrations(
                plugin_dir=self.dir_path,
                user_base_dir=self.base_dir,
                logger=self._log,
                default_configs=default_configs
            )
            
            # 記錄遷移結果
            if results.get('tags_migration'):
                self._log("[用户标签.csv] 資料遷移完成")
                
        except Exception as e:
            self._log(f"資料遷移失敗: {str(e)}")
            # 遷移失敗不影響正常執行，僅記錄日誌

    # --- 統一日誌輸出 ---
    def _log(self, msg: str):
        """統一控制檯日誌字首"""
        from .utils.common import _ANSI_CLEAR_EOL
        print(f"\r{_ANSI_CLEAR_EOL}✨ {msg}", flush=True)

    # ---模板載入---
    def _load_template(self, template_name: str, fallback: dict = None) -> dict:
        """
        從模板檔案載入預設設定
        
        引數:
            template_name: 模板名稱（不含副檔名和_template字尾）
            fallback: 載入失敗時的退回預設值
            
        返回:
            設定字典（包含 __config_version 用於版本管理）
        """
        template_path = os.path.join(self.templates_dir, f"{template_name}_template.json")
        try:
            with open(template_path, "r", encoding="utf-8") as f:
                data = json.load(f)
                # 取得版本號並儲存，用於後續比對
                template_version = data.get("__config_version", "2.0")
                self._template_versions[template_name] = template_version
                return data
        except Exception as e:
            self._log(f"載入模板 {template_name} 失敗: {str(e)}，使用退回值")
            # 確保 fallback 也包含版本號
            if fallback is None:
                fallback = {}
            # 如果 fallback 沒有版本號，新增預設版本號
            if "__config_version" not in fallback:
                fallback = {"__config_version": "2.0", **fallback}
            self._template_versions[template_name] = "2.0"
            return fallback

    def _get_config_version(self, config: dict) -> str:
        """
        取得設定版本號（相容新舊兩種版本欄位）
        
        版本欄位優先順序:
        1. __config_version (新版本欄位，如 "2.0.0")
        2. version (舊版本欄位，如 "2.0" 或 "1.0")
        3. 預設返回 "1.0"（無版本欄位視為最舊版本）
        
        返回:
            版本字串，如 "2.0.0"、"2.0" 或 "1.0"
        """
        # 優先使用新版本欄位
        if "__config_version" in config:
            return config["__config_version"]
        # 相容舊版本欄位
        return config.get("version", "1.0")
    
    def _is_v2_config(self, config: dict) -> bool:
        """
        檢查設定是否為 v2.0 或更高版本
        
        返回:
        True 表示 v2.0 或更高版本 (1.9 也視為 v2 格式，用於增量測試)
        """
        version = self._get_config_version(config)
        try:
            v_float = float(version)
            return v_float >= 1.9
        except ValueError:
            # 如果不是數字（如 "2.0.0"），取主版本號比較
            major_version = version.split(".")[0]
            try:
                return int(major_version) >= 2
            except ValueError:
                return False

    # --- 注意：以下方法已遷移到 migration_tool.py ---
    # - _apply_migrated_api_keys
    # - _migrate_provider_to_service
    # - _create_or_update_custom_service
    # - _match_service_by_provider
    # - _check_and_add_missing_services
    # 設定檔的建立、遷移和增量更新統一由 migration_tool 處理


    def _atomic_write_json(self, file_path: str, data: dict) -> bool:
        """
        原子性寫入 JSON 檔案
        
        採用"寫臨時檔案 + 原子性重新命名"的策略，確保檔案寫入的原子性：
        - 如果寫入成功，新檔案會替換舊檔案
        - 如果寫入失敗或被中斷，舊檔案保持不變
        
        引數:
            file_path: 目標檔案路徑
            data: 要儲存的資料字典
            
        返回:
            bool: 儲存成功返回 True，失敗返回 False
        """
        temp_fd = None
        temp_path = None
        
        try:
            # ---步驟1：寫入臨時檔案---
            # 在同一目錄下建立臨時檔案（確保在同一檔案系統，rename 才是原子的）
            temp_fd, temp_path = tempfile.mkstemp(
                dir=os.path.dirname(file_path),
                suffix='.tmp',
                prefix='.tmp_'
            )
            
            # 完整寫入新設定到臨時檔案
            with os.fdopen(temp_fd, 'w', encoding='utf-8') as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                temp_fd = None  # 檔案已關閉，避免重複關閉
            
            # ---步驟2：原子性替換---
            # rename 操作是原子的，要麼成功替換，要麼失敗不變
            shutil.move(temp_path, file_path)
            temp_path = None  # 已移動，避免清理時刪除
            
            return True
            
        except Exception as e:
            self._log(f"原子性寫入 JSON 檔案失敗 [{os.path.basename(file_path)}]: {str(e)}")
            return False
            
        finally:
            # 清理臨時檔案（如果寫入失敗）
            if temp_fd is not None:
                try:
                    os.close(temp_fd)
                except:
                    pass
            
            if temp_path is not None and os.path.exists(temp_path):
                try:
                    os.unlink(temp_path)
                except:
                    pass

    def load_config(self):
        """載入設定檔"""
        try:
            with open(self.config_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            self._log(f"載入設定檔失敗: {str(e)}")
            return self.default_config

    def save_config(self, config):
        """儲存設定檔"""
        return self._atomic_write_json(self.config_path, config)

    def load_system_prompts(self):
        """載入系統提示詞設定"""
        try:
            with open(self.system_prompts_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            self._log(f"載入系統提示詞設定失敗: {str(e)}")
            return self.default_system_prompts

    def save_system_prompts(self, system_prompts):
        """儲存系統提示詞設定"""
        return self._atomic_write_json(self.system_prompts_path, system_prompts)

    def load_active_prompts(self):
        """載入啟用的提示詞設定"""
        try:
            with open(self.active_prompts_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            self._log(f"載入啟用的提示詞設定失敗: {str(e)}")
            return self.default_active_prompts

    def save_active_prompts(self, active_prompts):
        """儲存啟用的提示詞設定"""
        return self._atomic_write_json(self.active_prompts_path, active_prompts)

    def load_user_tags(self):
        """載入使用者標籤設定"""
        try:
            with open(self.tags_user_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            self._log(f"載入使用者標籤設定失敗: {str(e)}")
            return self.default_user_tags

    def save_user_tags(self, user_tags):
        """儲存使用者標籤設定"""
        return self._atomic_write_json(self.tags_user_path, user_tags)

    def load_kontext_presets(self):
        """載入Kontext預設設定"""
        try:
            with open(self.kontext_presets_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            self._log(f"載入Kontext預設設定失敗: {str(e)}")
            return {}

    def save_kontext_presets(self, kontext_presets):
        """儲存Kontext預設設定"""
        return self._atomic_write_json(self.kontext_presets_path, kontext_presets)



    # --- 注意：ensure_tags_csv_exists 和 CSV 標籤遷移已遷移到 migration_tool.py ---



    def list_tags_files(self) -> list:
        """列出tags目錄下所有CSV檔案"""
        try:
            files = []
            for filename in os.listdir(self.tags_dir):
                if filename.endswith(".csv"):
                    files.append(filename)
            return sorted(files)
        except Exception as e:
            self._log(f"列出標籤檔案失敗: {str(e)}")
            return []

    def load_tags_csv(self, filename: str) -> dict:
        """載入CSV標籤檔案，返回巢狀字典結構"""
        csv_path = os.path.join(self.tags_dir, filename)
        if not os.path.exists(csv_path):
            self._log(f"CSV檔案不存在: {filename}")
            return {}
        
        # 嘗試多種編碼，優先嚐試 utf-8-sig (Excel預設UTF-8)，然後是 gbk (Excel預設ANSI)，最後是 utf-8
        encodings = ['utf-8-sig', 'gbk', 'gb18030', 'utf-8']
        
        for encoding in encodings:
            try:
                result = {}
                with open(csv_path, "r", encoding=encoding, newline="") as f:
                    reader = csv.reader(f)
                    try:
                        header = next(reader, None)  # 跳過表頭
                    except StopIteration:
                        return {} # 空檔案
                    
                    for row in reader:
                        # 過濾無效行
                        if not row or not any(cell.strip() for cell in row):
                            continue
                            
                        # 至少需要兩列：標籤名, 標籤值
                        if len(row) < 2:
                            continue
                        
                        tag_name = row[0].strip()
                        tag_value = row[1].strip()
                        
                        if not tag_name:
                            continue
                            
                        # 分類路徑：從第3列開始，過濾空值
                        categories = [c.strip() for c in row[2:] if c.strip()]
                        
                        # 構建巢狀結構
                        current = result
                        for cat in categories:
                            if cat not in current or not isinstance(current[cat], dict):
                                current[cat] = {}
                            current = current[cat]
                        
                        # 處理空分類佔位符：只建立分類結構，不新增標籤
                        if tag_name == "__empty__" or tag_name == "__placeholder__":
                            continue
                        
                        # 新增標籤
                        current[tag_name] = tag_value
                
                return result
            except UnicodeDecodeError:
                continue
            except Exception as e:
                self._log(f"載入CSV標籤失敗 ({encoding}): {str(e)}")
                continue
        
        self._log(f"無法載入CSV檔案: {filename}，嘗試了所有編碼均失敗")
        return {}

    def save_tags_csv(self, filename: str, tags: dict) -> bool:
        """儲存標籤資料到CSV檔案"""
        csv_path = os.path.join(self.tags_dir, filename)
        
        try:
            rows = []
            max_depth = 0
            
            def extract_tags(obj, path: list):
                nonlocal max_depth
                # 確保 obj 是字典型別
                if not isinstance(obj, dict):
                    return
                
                # 如果是空分類（空字典），新增佔位行
                if len(obj) == 0 and path:
                    # 使用 __empty__ 作為佔位符標記空分類
                    rows.append(["__empty__", ""] + path)
                    max_depth = max(max_depth, len(path))
                    return
                
                for key, value in obj.items():
                    if isinstance(value, str):
                        rows.append([key, value] + path)
                        max_depth = max(max_depth, len(path))
                    elif isinstance(value, dict):
                        extract_tags(value, path + [key])
            
            # 提取所有標籤
            extract_tags(tags, [])
            
            if not rows:
                self._log(f"儲存CSV標籤: 資料為空")
                # 如果資料為空，寫入只含表頭的檔案或保持現狀？
                # 通常為了防止誤刪，如果 tags 為空暫不操作或清空檔案。
                # 這裡選擇寫入表頭：
                with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
                    writer = csv.writer(f)
                    writer.writerow(["標籤名", "標籤值"])
                return True

            # 動態構建表頭
            header = ["標籤名", "標籤值"]
            for i in range(max_depth):
                num_zh = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]
                suffix = num_zh[i] if i < len(num_zh) else str(i + 1)
                header.append(f"{suffix}級分類")
            
            with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
                writer = csv.writer(f)
                writer.writerow(header)
                for row in rows:
                    # 補齊長度以匹配表頭
                    while len(row) < len(header):
                        row.append("")
                    # 確保 row 長度不超過表頭（防禦性）
                    writer.writerow(row[:len(header)])
            
            return True
        except Exception as e:
            self._log(f"儲存CSV標籤失敗: {str(e)}")
            return False

    def get_tags_selection(self) -> dict:
        """取得使用者選擇的標籤檔案"""
        try:
            if os.path.exists(self.tags_selection_path):
                with open(self.tags_selection_path, "r", encoding="utf-8") as f:
                    return json.load(f)
            return self.default_tags_selection
        except Exception as e:
            self._log(f"讀取標籤選擇失敗: {str(e)}")
            return self.default_tags_selection

    def save_tags_selection(self, selection: dict) -> bool:
        """儲存使用者選擇的標籤檔案"""
        try:
            with open(self.tags_selection_path, "w", encoding="utf-8") as f:
                json.dump(selection, f, ensure_ascii=False, indent=2)
            return True
        except Exception as e:
            self._log(f"儲存標籤選擇失敗: {str(e)}")
            return False

    def get_favorites(self) -> dict:
        """取得收藏列表"""
        user_tags = self.load_user_tags()
        favorites = user_tags.get("favorites", {})
        
        # 相容性處理：如果是列表，轉換為字典
        if isinstance(favorites, list):
            new_favorites = {}
            for item in favorites:
                if isinstance(item, str):
                    new_favorites[item] = item
                elif isinstance(item, dict):
                    name = item.get("name", item.get("value"))
                    value = item.get("value")
                    if name and value:
                        new_favorites[name] = value
            return new_favorites
            
        return favorites

    def add_favorite(self, tag_value: str, tag_name: str = None, category: str = "預設") -> bool:
        """新增收藏"""
        try:
            user_tags = self.load_user_tags()
            favorites = user_tags.get("favorites", {})
            
            # 相容性遷移：如果是一維字典 {name: value}，無需強制遷移，但新新增的會放入 category
            # 如果是列表，先遷移為字典
            if isinstance(favorites, list):
                favorites = self.get_favorites()
                
            name = tag_name if tag_name else tag_value
            
            # 使用巢狀結構 {分類: {名稱: 值}}
            if category not in favorites:
                # 檢查是否存在舊的平鋪結構，如果有，且category是預設，可能混雜
                # 這裡簡單處理：如果 favorites 只有鍵值對且都不是字典，說明是舊版平鋪
                # 但為了不破壞舊資料，我們在頂層只儲存分類字典
                # 如果 favorites 中已有非字典的值，說明是舊版平鋪結構 {name: value}
                # 我們將它們移動到 "預設" 分類
                has_legacy = any(not isinstance(v, dict) for v in favorites.values())
                if has_legacy:
                    legacy_items = {k: v for k, v in favorites.items() if not isinstance(v, dict)}
                    # 清除舊項
                    for k in legacy_items:
                        del favorites[k]
                    # 初始化預設分類
                    if "預設" not in favorites:
                        favorites["預設"] = {}
                    favorites["預設"].update(legacy_items)
                
                if category not in favorites:
                    favorites[category] = {}

            # 如果 favorites[category] 不是字典（防禦性程式設計），初始化為字典
            if not isinstance(favorites.get(category), dict):
                favorites[category] = {}

            favorites[category][name] = tag_value
            
            user_tags["favorites"] = favorites
            return self.save_user_tags(user_tags)
        except Exception as e:
            self._log(f"新增收藏失敗: {str(e)}")
            return False

    def remove_favorite(self, tag_value: str, category: str = None) -> bool:
        """移除收藏"""
        try:
            user_tags = self.load_user_tags()
            favorites = user_tags.get("favorites", {})
            
            # 相容性遷移
            if isinstance(favorites, list):
                favorites = self.get_favorites()
            
            removed = False
            
            # 如果指定了分類，只在指定分類中刪除
            if category:
                # 嘗試直接匹配分類（完全匹配）
                target_categories = [category]
                
                # 如果沒找到，嘗試模糊匹配（處理檔名字尾差異）
                if category not in favorites:
                    # 比如 category 是 "foo"，favorites裡有 "foo.csv" 或相反
                    # 但通常 favorites 裡的 key 已經是去字尾的
                    pass

                for cat in target_categories:
                    if cat in favorites and isinstance(favorites[cat], dict):
                        # 根據值刪除
                        keys_to_remove = [k for k, v in favorites[cat].items() if v == tag_value]
                        for k in keys_to_remove:
                            del favorites[cat][k]
                            removed = True
                            
                        # 如果該分類空了，是否刪除分類鍵？暫時保留
            else:
                # 未指定分類，遞迴全部刪除（舊邏輯）
                # 如果是舊版平鋪結構
                if any(not isinstance(v, dict) for v in favorites.values()):
                    keys_to_remove = [k for k, v in favorites.items() if not isinstance(v, dict) and v == tag_value]
                    for k in keys_to_remove:
                        del favorites[k]
                        removed = True
                
                # 如果是新版巢狀結構
                for cat, items in favorites.items():
                    if isinstance(items, dict):
                        keys_to_remove = [k for k, v in items.items() if v == tag_value]
                        for k in keys_to_remove:
                            del items[k]
                            removed = True
            
            if removed:
                user_tags["favorites"] = favorites
                return self.save_user_tags(user_tags)
                
            return True
        except Exception as e:
            self._log(f"移除收藏失敗: {str(e)}")
            return False

    def get_system_prompts(self):
        """取得系統提示詞設定 (合併提示詞定義和啟用狀態)"""
        system_prompts = self.load_system_prompts()
        active_prompts = self.load_active_prompts()
        system_prompts['active_prompts'] = active_prompts
        return system_prompts

    def update_system_prompts(self, system_prompts):
        """更新系統提示詞設定 (僅更新提示詞定義)"""
        prompts_to_save = system_prompts.copy()
        if 'active_prompts' in prompts_to_save:
            del prompts_to_save['active_prompts']
        return self.save_system_prompts(prompts_to_save)

    def update_active_prompts(self, active_prompts):
        """更新所有啟用的提示詞"""
        return self.save_active_prompts(active_prompts)

    def update_active_prompt(self, prompt_type, prompt_id):
        """更新單個啟用的提示詞"""
        active_prompts = self.load_active_prompts()
        active_prompts[prompt_type] = prompt_id
        return self.save_active_prompts(active_prompts)

    def get_llm_config(self):
        """取得LLM設定"""
        config = self.load_config()
        current_service_info = config.get('current_services', {}).get('llm')
        
        # 適配新舊格式:支援字串(舊)和字典(新)
        if isinstance(current_service_info, str):
            # 舊格式: "service_id"
            current_service_id = current_service_info
            current_model_name = None
        elif isinstance(current_service_info, dict):
            # 新格式: {"service": "service_id", "model": "model_name"}
            current_service_id = current_service_info.get('service')
            current_model_name = current_service_info.get('model')
        else:
            # 未設定
            current_service_id = None
            current_model_name = None
        
        if not current_service_id:
            # 沒有選取的服務，返回預設結構
            return self._get_empty_llm_config()
        
        # 查詢對應的服務
        service = self._get_service_by_id(current_service_id)
        if not service:
            return self._get_empty_llm_config()
        
        # 取得LLM模型列表
        llm_models = service.get('llm_models', [])
        
        # 如果指定了模型名稱,嘗試查詢
        target_model = None
        if current_model_name:
            target_model = next((m for m in llm_models if m.get('name') == current_model_name), None)
        
        # 如果未找到指定模型,使用預設模型或第一個模型
        if not target_model:
            target_model = next((m for m in llm_models if m.get('is_default')), 
                                llm_models[0] if llm_models else None)
        
        if not target_model:
            return self._get_empty_llm_config()
        
        # 直接取得API Key（明文儲存）
        api_key = service.get('api_key', '')
        
        # 返回設定
        return {
            "provider": service.get('id', ''),  # 使用service_id作為provider
            "model": target_model.get('name', ''),
            "base_url": service.get('base_url', ''),
            "api_key": api_key,
            "temperature": target_model.get('temperature', 0.7),
            "max_tokens": target_model.get('max_tokens', 1000),
            "top_p": target_model.get('top_p', 0.9),
            "auto_unload": service.get('auto_unload', True) if service.get('type') == 'ollama' else None,
            "providers": {}  # v2.0中不再使用此欄位
        }

    
    def _get_empty_llm_config(self):
        """返回空的LLM設定"""
        return {
            "provider": "",
            "model": "",
            "base_url": "",
            "api_key": "",
            "temperature": 0.7,
            "max_tokens": 1000,
            "top_p": 0.9,
            "providers": {}
        }
    
    def _get_service_by_id(self, service_id: str) -> dict:
        """根據ID取得服務設定"""
        config = self.load_config()
        services = config.get('model_services', [])
        for service in services:
            if service.get('id') == service_id:
                return service
        return None

    def get_vision_config(self):
        """取得視覺模型設定"""
        config = self.load_config()
        current_service_info = config.get('current_services', {}).get('vlm')
        
        # 適配新舊格式:支援字串(舊)和字典(新)
        if isinstance(current_service_info, str):
            # 舊格式: "service_id"
            current_service_id = current_service_info
            current_model_name = None
        elif isinstance(current_service_info, dict):
            # 新格式: {"service": "service_id", "model": "model_name"}
            current_service_id = current_service_info.get('service')
            current_model_name = current_service_info.get('model')
        else:
            # 未設定
            current_service_id = None
            current_model_name = None
        
        if not current_service_id:
            # 沒有選取的服務，返回預設結構
            return self._get_empty_vision_config()
        
        # 查詢對應的服務
        service = self._get_service_by_id(current_service_id)
        if not service:
            return self._get_empty_vision_config()
        
        # 取得VLM模型列表
        vlm_models = service.get('vlm_models', [])
        
        # 如果指定了模型名稱,嘗試查詢
        target_model = None
        if current_model_name:
            target_model = next((m for m in vlm_models if m.get('name') == current_model_name), None)
        
        # 如果未找到指定模型,使用預設模型或第一個模型
        if not target_model:
            target_model = next((m for m in vlm_models if m.get('is_default')), 
                                vlm_models[0] if vlm_models else None)
        
        if not target_model:
            return self._get_empty_vision_config()
        
        # 直接取得API Key（明文儲存）
        api_key = service.get('api_key', '')
        
        # 返回設定
        return {
            "provider": service.get('id', ''),  # 使用service_id作為provider
            "model": target_model.get('name', ''),
            "base_url": service.get('base_url', ''),
            "api_key": api_key,
            "temperature": target_model.get('temperature', 0.7),
            "max_tokens": target_model.get('max_tokens', 4096),
            "top_p": target_model.get('top_p', 0.9),
            "auto_unload": service.get('auto_unload', True) if service.get('type') == 'ollama' else None,
            "providers": {}  # v2.0中不再使用此欄位
        }
    
    def _get_empty_vision_config(self):
        """返回空的視覺模型設定"""
        return {
            "provider": "",
            "model": "",
            "base_url": "",
            "api_key": "",
            "temperature": 0.7,
            "max_tokens": 4096,
            "top_p": 0.9,
            "providers": {}
        }

    def _get_translate_fallback_config(self):
        """翻譯未設定時，改用第一個有 LLM 模型的服務。"""
        config = self.load_config()
        services = config.get('model_services', [])
        for service in services:
            models = service.get('llm_models', [])
            if not models:
                continue
            target_model = next((m for m in models if m.get('is_default')), models[0])
            return {
                "provider": service.get('id', ''),
                "model": target_model.get('name', ''),
                "base_url": service.get('base_url', ''),
                "api_key": service.get('api_key', ''),
                "temperature": target_model.get('temperature', 0.7),
                "max_tokens": target_model.get('max_tokens', 1000),
                "top_p": target_model.get('top_p', 0.9),
                "auto_unload": service.get('auto_unload', True) if service.get('type') == 'ollama' else None,
                "providers": {}
            }
        return {
            "provider": "",
            "model": "",
            "base_url": "",
            "api_key": "",
            "temperature": 0.7,
            "max_tokens": 1000,
            "top_p": 0.9,
            "providers": {}
        }

    def get_translate_config(self):
        """取得翻譯服務設定；只支援 LLM 翻譯。"""
        config = self.load_config()
        current_service_info = config.get('current_services', {}).get('translate')

        if isinstance(current_service_info, str):
            current_service_id = current_service_info
            current_model_name = None
        elif isinstance(current_service_info, dict):
            current_service_id = current_service_info.get('service')
            current_model_name = current_service_info.get('model')
        else:
            current_service_id = None
            current_model_name = None

        service = self._get_service_by_id(current_service_id) if current_service_id else None
        if not service:
            return self._get_translate_fallback_config()

        llm_models = service.get('llm_models', [])
        target_model = None
        if current_model_name:
            target_model = next((m for m in llm_models if m.get('name') == current_model_name), None)
        if not target_model:
            target_model = next((m for m in llm_models if m.get('is_default')),
                                llm_models[0] if llm_models else None)
        if not target_model:
            return self._get_translate_fallback_config()

        return {
            "provider": service.get('id', ''),
            "model": target_model.get('name', ''),
            "base_url": service.get('base_url', ''),
            "api_key": service.get('api_key', ''),
            "temperature": target_model.get('temperature', 0.7),
            "max_tokens": target_model.get('max_tokens', 1000),
            "top_p": target_model.get('top_p', 0.9),
            "auto_unload": service.get('auto_unload', True) if service.get('type') == 'ollama' else None,
            "providers": {}
        }

    def validate_and_fix_translate_service(self):
        """把舊的 baidu 或無效翻譯設定遷移到第一個可用 LLM。"""
        config = self.load_config()
        changed = False
        if 'baidu_translate' in config:
            config.pop('baidu_translate', None)
            changed = True
        current_services = config.get('current_services', {})
        current = current_services.get('translate')
        current_id = current.get('service') if isinstance(current, dict) else current
        service = self._get_service_by_id(current_id) if current_id else None
        models = service.get('llm_models', []) if service else []

        if service and models:
            return self.save_config(config) if changed else False

        migrated = False
        if not service or not models:
            for candidate in config.get('model_services', []):
                candidate_models = candidate.get('llm_models', [])
                if not candidate_models:
                    continue
                service = candidate
                models = candidate_models
                migrated = True
                break

        if not migrated:
            return self.save_config(config) if changed else False

        target_model = next((m for m in models if m.get('is_default')), models[0])
        current_services['translate'] = {
            "service": service.get('id', ''),
            "model": target_model.get('name', ''),
        }
        config['current_services'] = current_services
        return self.save_config(config)

    def get_settings(self):
        """取得ComfyUI使用者設定（從設定檔讀取）"""
        try:
            # ComfyUI的設定檔通常位於 user/default/comfy.settings.json
            # 需要找到ComfyUI的根目錄
            import sys
            
            # 嘗試從多個可能的路徑查詢設定檔
            possible_paths = []
            
            # 方法1: 透過目前檔案路徑向上查詢
            current_dir = os.path.dirname(os.path.abspath(__file__))
            # custom_nodes/comfyui_prompt_assistant -> custom_nodes -> ComfyUI
            comfyui_root = os.path.dirname(os.path.dirname(current_dir))
            possible_paths.append(os.path.join(comfyui_root, "user", "default", "comfy.settings.json"))
            
            # 方法2: 透過sys.path查詢
            for path in sys.path:
                if 'ComfyUI' in path:
                    possible_paths.append(os.path.join(path, "user", "default", "comfy.settings.json"))
            
            # 嘗試讀取設定檔
            for settings_path in possible_paths:
                if os.path.exists(settings_path):
                    try:
                        with open(settings_path, 'r', encoding='utf-8') as f:
                            settings_data = json.load(f)
                            # 返回設定資料
                            return settings_data
                    except Exception as e:
                        self._log(f"讀取設定檔失敗: {settings_path}, 錯誤: {str(e)}")
                        continue
            
            # 如果都找不到，返回空字典
            return {}
            
        except Exception as e:
            # 如果無法取得，返回空字典
            self._log(f"取得使用者設定失敗: {str(e)}")
            return {}

    def validate_and_fix_active_prompts(self):
        """
        驗證啟用提示詞是否存在，如果不存在則修復
        
        注意：此方法只修復 active_prompts.json（切換到存在的提示詞）
        不會恢復 system_prompts.json 中被刪除的內容（尊重使用者的刪除操作）
        """
        try:
            system_prompts = self.load_system_prompts()
            active_prompts = self.load_active_prompts()

            # 標記是否需要更新啟用提示詞
            modified = False

            # 檢查並修復擴寫提示詞
            if "expand" in active_prompts:
                expand_id = active_prompts["expand"]
                expand_prompts = system_prompts.get("expand_prompts", {})
                
                if expand_id not in expand_prompts:
                    # 啟用的提示詞不存在，切換到第一個可用的
                    if expand_prompts:
                        first_expand_id = next(iter(expand_prompts))
                        active_prompts["expand"] = first_expand_id
                        self._log(f"啟用的擴寫提示詞 '{expand_id}' 不存在，已切換到 '{first_expand_id}'")
                        modified = True
                    else:
                        # 沒有可用的擴寫提示詞，清空啟用
                        active_prompts["expand"] = ""
                        self._log(f"警告：沒有可用的擴寫提示詞")
                        modified = True

            # 檢查並修復中文反推提示詞
            if "vision_zh" in active_prompts:
                vision_zh_id = active_prompts["vision_zh"]
                vision_prompts = system_prompts.get("vision_prompts", {})
                zh_prompts = {k: v for k, v in vision_prompts.items() if k.startswith("vision_zh_")}
                
                if vision_zh_id not in vision_prompts:
                    if zh_prompts:
                        first_id = next(iter(zh_prompts))
                        active_prompts["vision_zh"] = first_id
                        self._log(f"啟用的中文反推提示詞 '{vision_zh_id}' 不存在，已切換到 '{first_id}'")
                        modified = True
                    else:
                        active_prompts["vision_zh"] = ""
                        self._log(f"警告：沒有可用的中文反推提示詞")
                        modified = True

            # 檢查並修復英文反推提示詞
            if "vision_en" in active_prompts:
                vision_en_id = active_prompts["vision_en"]
                vision_prompts = system_prompts.get("vision_prompts", {})
                en_prompts = {k: v for k, v in vision_prompts.items() if k.startswith("vision_en_")}
                
                if vision_en_id not in vision_prompts:
                    if en_prompts:
                        first_id = next(iter(en_prompts))
                        active_prompts["vision_en"] = first_id
                        self._log(f"啟用的英文反推提示詞 '{vision_en_id}' 不存在，已切換到 '{first_id}'")
                        modified = True
                    else:
                        active_prompts["vision_en"] = ""
                        self._log(f"警告：沒有可用的英文反推提示詞")
                        modified = True

            # 如果需要更新，儲存修復後的啟用提示詞
            if modified:
                self.save_active_prompts(active_prompts)
                self._log("已完成啟用提示詞的驗證和修復")

        except Exception as e:
            self._log(f"驗證啟用提示詞異常: {str(e)}")



    def validate_and_fix_model_params(self):
        """
        驗證並修復模型引數設定
        注意: v2.0版本中，模型引數直接儲存在 model_services 陣列的模型物件中，
        這個方法主要用於確保設定檔存在和格式正確
        """
        try:
            config = self.load_config()
            
            # 確保是 v2.0 格式
            if not self._is_v2_config(config):
                self._log("[config.json] 警告: 檢測到舊版本設定，請手動建立新的設定檔或使用預設設定")
                return
            
            # v2.0 格式中，引數已經在各個服務的模型列表中，無需額外驗證
            # 如果需要補全缺失的服務或模型引數，應該在服務商管理API中處理
            
        except Exception as e:
            self._log(f"[config.json] 驗證模型引數設定時出錯: {str(e)}")


    # --- API Key 安全相關方法（方案A）---
    
    @staticmethod
    def mask_api_key(api_key: str) -> str:
        """
        掩碼API Key，只顯示首尾部分
        用於前端安全顯示，防止API Key在Network中明文可見
        
        引數:
            api_key: 明文API Key
            
        返回:
            str: 掩碼後的API Key
            
        示例:
            - sk-abc123xyz789 -> sk-abc***xyz789
            - 短Key (< 8字元) -> ***
            - 空字串 -> ""
        """
        if not api_key:
            return ""
        if len(api_key) < 8:
            return "***"
        # 顯示前6個字元和後4個字元
        return f"{api_key[:6]}***{api_key[-4:]}"
    
    def get_llm_config_masked(self):
        """
        取得LLM設定（API Key掩碼版本）
        用於前端顯示，不暴露完整API Key
        
        返回:
            Dict: LLM設定，api_key欄位被掩碼
        """
        config = self.get_llm_config()
        
        if 'api_key' in config:
            # 掩碼API Key
            config['api_key_masked'] = self.mask_api_key(config['api_key'])
            config['api_key_exists'] = bool(config['api_key'])
            # 移除明文API Key
            del config['api_key']
        
        # 處理所有providers的API Key
        if 'providers' in config:
            for provider_name, provider_config in config['providers'].items():
                if 'api_key' in provider_config:
                    provider_config['api_key_masked'] = self.mask_api_key(provider_config['api_key'])
                    provider_config['api_key_exists'] = bool(provider_config['api_key'])
                    del provider_config['api_key']
        
        return config
    
    def get_vision_config_masked(self):
        """
        取得視覺模型設定（API Key掩碼版本）
        用於前端顯示，不暴露完整API Key
        
        返回:
            Dict: 視覺模型設定，api_key欄位被掩碼
        """
        config = self.get_vision_config()
        
        if 'api_key' in config:
            # 掩碼API Key
            config['api_key_masked'] = self.mask_api_key(config['api_key'])
            config['api_key_exists'] = bool(config['api_key'])
            # 移除明文API Key
            del config['api_key']
        
        # 處理所有providers的API Key
        if 'providers' in config:
            for provider_name, provider_config in config['providers'].items():
                if 'api_key' in provider_config:
                    provider_config['api_key_masked'] = self.mask_api_key(provider_config['api_key'])
                    provider_config['api_key_exists'] = bool(provider_config['api_key'])
                    del provider_config['api_key']
        
        return config
    
    # --- 服務商管理方法（CRUD）---
    
    def get_all_services(self):
        """
        取得所有服務商列表
        
        返回:
            List[Dict]: 服務商列表
        """
        config = self.load_config()
        
        if self._is_v2_config(config):
            return config.get('model_services', [])
        else:
            # v1.0不支援此功能
            return []
    
    def get_service(self, service_id: str):
        """
        取得指定服務商的完整設定
        
        引數:
            service_id: 服務商ID
            
        返回:
            Dict: 服務商設定，不存在返回None
        """
        return self._get_service_by_id(service_id)
    
    def create_service(self, service_type: str, name: str = "", base_url: str = "", 
                      api_key: str = "", description: str = ""):
        """
        建立新的服務商
        
        引數:
            service_type: 服務型別 ('openai_compatible' 或 'ollama')
            name: 服務商名稱（如果為空，自動生成）
            base_url: Base URL
            api_key: API Key（明文儲存）
            description: 描述
            
        返回:
            str: 新建立的service_id，失敗返回None
        """
        try:
            config = self.load_config()
            
            if not self._is_v2_config(config):
                self._log("建立服務商失敗: 設定版本過低，請先遷移到v2.0")
                return None
            
            # 取得現有服務商列表
            current_services = config.get('model_services', [])
            
            # 生成服務商ID和名稱
            service_id, auto_name = self._generate_service_id_and_name(service_type, current_services)
            
            # 如果使用者沒有提供名稱，使用自動生成的名稱
            if not name:
                name = auto_name
            
            # 建立服務設定
            new_service = {
                "id": service_id,
                "type": service_type,
                "name": name,
                "description": description,
                "base_url": base_url,
                "api_key": api_key or "",
                "disable_thinking": True,
                "enable_advanced_params": True,
                "filter_thinking_output": True,
                "llm_models": [],
                "vlm_models": []
            }
            
            # Ollama特有設定
            if service_type == "ollama":
                new_service["auto_unload"] = True
            
            # 新增到設定
            if 'model_services' not in config:
                config['model_services'] = []
            
            config['model_services'].append(new_service)
            
            # 儲存設定
            if self.save_config(config):
                self._log(f"成功建立服務商: {name} (ID: {service_id})")
                return service_id
            else:
                self._log(f"儲存服務商設定失敗: {name}")
                return None
                
        except Exception as e:
            self._log(f"建立服務商異常: {str(e)}")
            import traceback
            traceback.print_exc()
            return None
    
    def _generate_service_id_and_name(self, service_type: str, current_services: list) -> tuple:
        """
        生成服務商ID和預設名稱
        
        引數:
            service_type: 服務型別
            current_services: 現有服務商列表
            
        返回:
            tuple: (service_id, default_name)
        """
        import random
        
        # 型別對映
        type_map = {
            "ollama": {
                "name_prefix": "Ollama服務",
                "id_prefix": "ollama"
            },
            "openai_compatible": {
                "name_prefix": "通用服務",
                "id_prefix": "service"
            }
        }
        
        # 取得型別設定
        type_config = type_map.get(service_type, {
            "name_prefix": "新服務",
            "id_prefix": service_type
        })
        
        name_prefix = type_config["name_prefix"]
        id_prefix = type_config["id_prefix"]
        
        # 收集已使用的編號
        existing_numbers = set()
        for service in current_services:
            sid = service.get('id', '')
            # 匹配格式：{id_prefix}_{數字}
            if sid.startswith(f"{id_prefix}_"):
                try:
                    num_str = sid.split('_')[-1]
                    if num_str.isdigit():
                        existing_numbers.add(int(num_str))
                except:
                    pass
        
        # 生成隨機三位數（100-999），最多嘗試100次
        max_attempts = 100
        for _ in range(max_attempts):
            random_number = random.randint(100, 999)
            if random_number not in existing_numbers:
                break
        else:
            # 如果100次都重複，使用更大的隨機數（4位數）
            random_number = random.randint(1000, 9999)
            while random_number in existing_numbers:
                random_number = random.randint(1000, 9999)
        
        # 生成ID和名稱
        service_id = f"{id_prefix}_{random_number}"
        default_name = f"{name_prefix}-{random_number}"
        
        return service_id, default_name
    
    def delete_service(self, service_id: str):
        """
        刪除服務商
        
        引數:
            service_id: 服務商ID
            
        返回:
            bool: 成功返回True
        """
        try:
            config = self.load_config()
            
            if not self._is_v2_config(config):
                self._log("刪除服務商失敗: 設定版本過低")
                return False
            
            services = config.get('model_services', [])
            
            # 查詢並刪除服務
            original_length = len(services)
            config['model_services'] = [s for s in services if s.get('id') != service_id]
            
            if len(config['model_services']) == original_length:
                self._log(f"刪除服務商失敗: 服務商不存在 (ID: {service_id})")
                return False
            
            # 如果刪除的是目前服務，清除current_services引用
            current_services = config.get('current_services', {})
            if current_services.get('llm') == service_id:
                current_services['llm'] = None
            if current_services.get('vlm') == service_id:
                current_services['vlm'] = None
            if current_services.get('translate') == service_id:
                current_services['translate'] = None
            
            # 儲存設定
            if self.save_config(config):
                self._log(f"成功刪除服務商: {service_id}")
                return True
            else:
                self._log(f"儲存設定失敗")
                return False
                
        except Exception as e:
            self._log(f"刪除服務商異常: {str(e)}")
            import traceback
            traceback.print_exc()
            return False

    def update_services_order(self, service_ids: list) -> bool:
        """
        更新服務商順序

        引數:
            service_ids: 服務商ID列表,按新順序排列

        返回:
            bool: 成功返回True
        """
        try:
            config = self.load_config()

            if not self._is_v2_config(config):
                self._log("更新服務商順序失敗: 設定版本過低")
                return False

            services = config.get('model_services', [])

            # 建立ID到服務的對映
            service_map = {s.get('id'): s for s in services}

            # 驗證所有service_id都存在
            for service_id in service_ids:
                if service_id not in service_map:
                    self._log(f"更新服務商順序失敗: 服務商不存在 (ID: {service_id})")
                    return False

            # 按新順序重建services陣列
            new_services = []
            for service_id in service_ids:
                new_services.append(service_map[service_id])

            # 新增未在service_ids中的服務(防止遺漏)
            for service_id, service in service_map.items():
                if service_id not in service_ids:
                    new_services.append(service)
                    self._log(f"警告: 服務商 {service_id} 不在新順序中,已追加到末尾")

            config['model_services'] = new_services

            # 儲存設定
            if self.save_config(config):
                self._log(f"成功更新服務商順序: {', '.join(service_ids)}")
                return True
            else:
                self._log("儲存設定失敗")
                return False

        except Exception as e:
            self._log(f"更新服務商順序異常: {str(e)}")
            import traceback
            traceback.print_exc()
            return False

    
    def update_service(self, service_id: str, **kwargs):
        """
        更新服務商設定
        
        引數:
            service_id: 服務商ID
            **kwargs: 要更新的欄位（name, description, base_url, api_key, auto_unload等）
            
        返回:
            bool: 成功返回True
        """
        try:
            config = self.load_config()
            
            if not self._is_v2_config(config):
                self._log("更新服務商失敗: 設定版本過低")
                return False
            
            # 查詢服務
            services = config.get('model_services', [])
            service = None
            service_index = -1
            
            for i, s in enumerate(services):
                if s.get('id') == service_id:
                    service = s
                    service_index = i
                    break
            
            if not service:
                self._log(f"更新服務商失敗: 服務商不存在 (ID: {service_id})")
                return False
            
            # 更新欄位
            if 'name' in kwargs:
                service['name'] = kwargs['name']
            
            if 'description' in kwargs:
                service['description'] = kwargs['description']
            
            if 'base_url' in kwargs:
                service['base_url'] = kwargs['base_url']
            
            if 'api_key' in kwargs:
                # 直接使用明文API Key
                service['api_key'] = kwargs['api_key'] or ""
            
            if 'auto_unload' in kwargs and service.get('type') == 'ollama':
                service['auto_unload'] = kwargs['auto_unload']
            
            if 'disable_thinking' in kwargs:
                service['disable_thinking'] = kwargs['disable_thinking']
            
            if 'enable_advanced_params' in kwargs:
                service['enable_advanced_params'] = kwargs['enable_advanced_params']
            
            if 'filter_thinking_output' in kwargs:
                service['filter_thinking_output'] = kwargs['filter_thinking_output']
            
            # 更新services陣列
            config['model_services'][service_index] = service
            
            # 儲存設定
            if self.save_config(config):
                self._log(f"成功更新服務商: {service_id}")
                return True
            else:
                self._log(f"儲存設定失敗")
                return False
                
        except Exception as e:
            self._log(f"更新服務商異常: {str(e)}")
            import traceback
            traceback.print_exc()
            return False
    
    def set_current_service(self, service_type: str, service_id: str, model_name: str = None):
        """
        設定目前使用的服務商和模型
        
        引數:
            service_type: 服務型別 ('llm', 'vlm', 或 'translate')
            service_id: 服務商ID
            model_name: 模型名稱(可選,如果不提供則使用該服務的預設模型或第一個模型)
            
        返回:
            bool: 成功返回True
        """
        try:
            config = self.load_config()
            
            if not self._is_v2_config(config):
                self._log("設定目前服務商失敗: 設定版本過低")
                return False
            
            # ---其他服務:驗證服務存在---
            service = self._get_service_by_id(service_id)
            if not service:
                self._log(f"設定目前服務商失敗: 服務商不存在 (ID: {service_id})")
                return False
            
            # 根據service_type確定模型列表欄位
            model_list_key = f'{service_type}_models'
            if service_type == 'translate':
                model_list_key = 'llm_models'
            
            # 如果提供了model_name,驗證模型是否存在
            if model_name:
                model_list = service.get(model_list_key, [])
                model_exists = any(m.get('name') == model_name for m in model_list)
                
                if not model_exists:
                    self._log(f"設定目前服務商失敗: 模型不存在 (模型: {model_name}, 服務: {service_id})")
                    return False
           
            # 確保current_services結構存在
            if 'current_services' not in config:
                config['current_services'] = {}
            
            # 取得目前服務資訊(相容舊格式)
            current_info = config['current_services'].get(service_type)
            
            # 設定新格式的current_services
            if model_name:
                # 明確指定了模型
                config['current_services'][service_type] = {
                    "service": service_id,
                    "model": model_name
                }
            else:
                # 未指定模型,使用預設模型或第一個模型
                model_list = service.get(model_list_key, [])
                
                # 查詢預設模型或第一個模型
                default_model = next((m for m in model_list if m.get('is_default')),
                                    model_list[0] if model_list else None)

                if default_model:
                    config['current_services'][service_type] = {
                        "service": service_id,
                        "model": default_model.get('name', '')
                    }
                else:
                    # 沒有模型,只設定服務
                    config['current_services'][service_type] = {
                        "service": service_id,
                        "model": ""
                    }
            
            # 儲存設定
            if self.save_config(config):
                service_name = service.get('name', service_id)
                log_model = f" | 模型:{model_name}" if model_name else ""
                self._log(f"成功設定目前{service_type}服務: {service_name}{log_model}")
                return True
            else:
                self._log(f"儲存設定失敗")
                return False
                
        except Exception as e:
            import traceback
            traceback.print_exc()
            return False
    
    # --- 模型管理方法 ---
    
    def add_model_to_service(self, service_id: str, model_type: str, model_name: str, 
                            temperature: float = 0.7, top_p: float = 0.9, max_tokens: int = 4096):
        """新增模型到服務商"""
        try:
            config = self.load_config()
            services = config.get('model_services', [])
            
            for i, service in enumerate(services):
                if service.get('id') == service_id:
                    model_list_key = 'llm_models' if model_type == 'llm' else 'vlm_models'
                    
                    if model_list_key not in service:
                        service[model_list_key] = []
                    
                    # 檢查是否已存在
                    if any(m.get('name') == model_name for m in service[model_list_key]):
                        self._log(f"模型已存在: {model_name}")
                        return False
                    
                    # 新增新模型
                    new_model = {
                        "name": model_name,
                        "is_default": len(service[model_list_key]) == 0,
                        "temperature": temperature,
                        "top_p": top_p,
                        "max_tokens": max_tokens
                    }
                    service[model_list_key].append(new_model)
                    config['model_services'][i] = service
                    
                    if self.save_config(config):
                        self._log(f"成功新增模型: {model_name}")
                        return True
                    return False
            
            self._log(f"服務商不存在: {service_id}")
            return False
        except Exception as e:
            self._log(f"新增模型異常: {str(e)}")
            return False
    
    def delete_model_from_service(self, service_id: str, model_type: str, model_name: str):
        """從服務商刪除模型"""
        try:
            config = self.load_config()
            services = config.get('model_services', [])
            
            for i, service in enumerate(services):
                if service.get('id') == service_id:
                    model_list_key = 'llm_models' if model_type == 'llm' else 'vlm_models'
                    
                    if model_list_key not in service:
                        return False
                    
                    original_length = len(service[model_list_key])
                    service[model_list_key] = [m for m in service[model_list_key] if m.get('name') != model_name]
                    
                    if len(service[model_list_key]) == original_length:
                        self._log(f"模型不存在: {model_name}")
                        return False
                    
                    # 如果刪除的是預設模型，設定第一個為預設
                    if len(service[model_list_key]) > 0:
                        if not any(m.get('is_default') for m in service[model_list_key]):
                            service[model_list_key][0]['is_default'] = True
                    
                    config['model_services'][i] = service
                    
                    if self.save_config(config):
                        self._log(f"成功刪除模型: {model_name}")
                        return True
                    return False
            
            self._log(f"服務商不存在: {service_id}")
            return False
        except Exception as e:
            self._log(f"刪除模型異常: {str(e)}")
            return False
    
    def set_default_model(self, service_id: str, model_type: str, model_name: str):
        """設定預設模型"""
        try:
            config = self.load_config()
            services = config.get('model_services', [])
            
            for i, service in enumerate(services):
                if service.get('id') == service_id:
                    model_list_key = 'llm_models' if model_type == 'llm' else 'vlm_models'
                    
                    if model_list_key not in service:
                        return False
                    
                    found = False
                    for model in service[model_list_key]:
                        if model.get('name') == model_name:
                            model['is_default'] = True
                            found = True
                        else:
                            model['is_default'] = False
                    
                    if not found:
                        self._log(f"模型不存在: {model_name}")
                        return False
                    
                    config['model_services'][i] = service
                    
                    if self.save_config(config):
                        self._log(f"成功設定預設模型: {model_name}")
                        return True
                    return False
            
            self._log(f"服務商不存在: {service_id}")
            return False
        except Exception as e:
            self._log(f"設定預設模型異常: {str(e)}")
            return False
    
    def update_model_order(self, service_id: str, model_type: str, model_names: list):
        """更新模型順序"""
        try:
            config = self.load_config()
            services = config.get('model_services', [])
            
            for i, service in enumerate(services):
                if service.get('id') == service_id:
                    model_list_key = 'llm_models' if model_type == 'llm' else 'vlm_models'
                    
                    if model_list_key not in service:
                        return False
                    
                    # 建立模型字典
                    model_dict = {m.get('name'): m for m in service[model_list_key]}
                    
                    # 按新順序重新排列
                    new_model_list = []
                    for name in model_names:
                        if name in model_dict:
                            new_model_list.append(model_dict[name])
                    
                    service[model_list_key] = new_model_list
                    config['model_services'][i] = service
                    
                    if self.save_config(config):
                        self._log(f"成功更新模型順序")
                        return True
                    return False
            
            self._log(f"服務商不存在: {service_id}")
            return False
        except Exception as e:
            self._log(f"更新模型順序異常: {str(e)}")
            return False
    
    def update_model_parameter(self, service_id: str, model_type: str, model_name: str, 
                               parameter_name: str, parameter_value):
        """更新模型引數"""
        try:
            config = self.load_config()
            services = config.get('model_services', [])
            
            for i, service in enumerate(services):
                if service.get('id') == service_id:
                    model_list_key = 'llm_models' if model_type == 'llm' else 'vlm_models'
                    
                    if model_list_key not in service:
                        return False
                    
                    # 查詢模型並更新引數
                    for model in service[model_list_key]:
                        if model.get('name') == model_name:
                            model[parameter_name] = parameter_value
                            config['model_services'][i] = service
                            
                            if self.save_config(config):
                                self._log(f"成功更新模型引數: {model_name}.{parameter_name} = {parameter_value}")
                                return True
                            return False
                    
                    self._log(f"模型不存在: {model_name}")
                    return False
            
            self._log(f"服務商不存在: {service_id}")
            return False
        except Exception as e:
            self._log(f"更新模型引數異常: {str(e)}")
            return False

# 建立全域性設定管理器例項
config_manager = ConfigManager()
