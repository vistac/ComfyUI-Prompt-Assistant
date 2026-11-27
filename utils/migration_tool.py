"""
資料遷移工具

用於處理舊版本設定檔到新版本的遷移
按需呼叫，不影響正常執行效能
"""

import os
import json
import csv


class MigrationTool:
    """資料遷移工具類"""

    def __init__(self, plugin_dir, user_base_dir, logger=None):
        """
        初始化遷移工具

        引數:
            plugin_dir: 外掛目錄路徑
            user_base_dir: 使用者設定基礎目錄
            logger: 日誌函式（可選）
        """
        self.plugin_dir = plugin_dir
        self.user_base_dir = user_base_dir
        if logger:
            self._log_func = logger
        else:
            def default_logger(msg):
                from .common import _ANSI_CLEAR_EOL
                print(f"\r{_ANSI_CLEAR_EOL}{msg}", flush=True)
            self._log_func = default_logger

        # 定義路徑
        self.legacy_config_dir = os.path.join(plugin_dir, "config")
        self.config_dir = os.path.join(user_base_dir, "config")
        self.tags_dir = os.path.join(user_base_dir, "tags")
        self.rules_dir = os.path.join(user_base_dir, "rules")

    def _log(self, msg: str):
        """統一日誌呼叫層"""
        self._log_func(msg)

    # ---版本比對工具---
    def _compare_versions(self, v1: str, v2: str) -> int:
        """
        比較兩個版本號

        返回:
            1: v1 > v2
            0: v1 == v2
            -1: v1 < v2
        """
        def parse(v):
            return [int(x) for x in str(v).split('.')]
        p1, p2 = parse(v1), parse(v2)
        # 補齊長度
        max_len = max(len(p1), len(p2))
        p1.extend([0] * (max_len - len(p1)))
        p2.extend([0] * (max_len - len(p2)))
        for a, b in zip(p1, p2):
            if a > b: return 1
            if a < b: return -1
        return 0

    # ---config.json 專用遷移---
    def ensure_config_json_exists(self, file_path: str, default_data: dict, legacy_path: str = None) -> bool:
        """
        確保 config.json 存在（專用遷移邏輯）

        邏輯:
        1. 檔案存在 → 跳過
        2. 檔案不存在 + 舊檔案存在 → 提取 API Key 和模型資訊，對映到新服務商
        3. 檔案不存在 + 無舊檔案 → 建立預設設定
        """
        if os.path.exists(file_path):
            return False

        os.makedirs(os.path.dirname(file_path), exist_ok=True)

        # 檢查舊版本檔案
        if legacy_path and os.path.exists(legacy_path):
            try:
                with open(legacy_path, 'r', encoding='utf-8') as f:
                    legacy_data = json.load(f)

                # 執行專用遷移：提取 API Key 和模型資訊
                migrated_data = self._migrate_config_api_keys_to_services(legacy_data, default_data)
                self._save_with_version(file_path, migrated_data, default_data)
                self._log("[config.json] 從外掛目錄遷移舊檔案完成（已提取 API Key 和模型資訊）")
                return True
            except Exception as e:
                self._log(f"[config.json] 遷移舊檔案失敗: {str(e)}，使用預設設定")

        # 建立預設設定
        self._log("[config.json] 檔案不存在，建立預設設定...")
        self._save_with_version(file_path, default_data, default_data)
        return True

    def _migrate_config_api_keys_to_services(self, legacy_data: dict, default_data: dict) -> dict:
        """
        從舊設定提取 API Key 和模型資訊，對映到新設定的服務商

        邏輯:
        1. 遍歷舊設定中有 API Key 的服務
        2. 在新設定中查詢對應的服務商 ID
        3. 如果找到，填入 API Key 和模型資訊
        4. 如果找不到，建立新服務商
        """
        import copy
        result = copy.deepcopy(default_data)

        # 提取舊設定中的服務資訊
        legacy_services = legacy_data.get('model_services', [])
        if not legacy_services:
            # 相容更舊的格式（llm/vlm providers）
            legacy_services = self._extract_legacy_providers(legacy_data)

        # 構建新設定服務商的 ID 對映
        new_services = result.get('model_services', [])
        service_id_map = {s.get('id'): i for i, s in enumerate(new_services)}

        for legacy_service in legacy_services:
            api_key = legacy_service.get('api_key', '').strip()
            if not api_key:
                continue

            service_id = legacy_service.get('id', '')

            if service_id in service_id_map:
                # 服務商存在，更新 API Key 和模型資訊
                idx = service_id_map[service_id]
                new_services[idx]['api_key'] = api_key

                # 遷移模型資訊
                for model_type in ['llm_models', 'vlm_models']:
                    legacy_models = legacy_service.get(model_type, [])
                    if legacy_models:
                        new_services[idx][model_type] = legacy_models

                # 遷移其他設定
                for key in ['base_url', 'auto_unload', 'disable_thinking', 'enable_advanced_params', 'filter_thinking_output']:
                    if key in legacy_service:
                        new_services[idx][key] = legacy_service[key]

                self._log(f"[config.json] 遷移服務商: {service_id}")
            else:
                # 服務商不存在，建立新服務商
                new_service = {
                    'id': service_id,
                    'type': legacy_service.get('type', 'openai_compatible'),
                    'name': legacy_service.get('name', service_id),
                    'description': legacy_service.get('description', f'{service_id}（從舊版遷移）'),
                    'base_url': legacy_service.get('base_url', ''),
                    'api_key': api_key,
                    'disable_thinking': legacy_service.get('disable_thinking', True),
                    'enable_advanced_params': legacy_service.get('enable_advanced_params', True),
                    'filter_thinking_output': legacy_service.get('filter_thinking_output', True),
                    'llm_models': legacy_service.get('llm_models', []),
                    'vlm_models': legacy_service.get('vlm_models', [])
                }
                new_services.append(new_service)
                self._log(f"[config.json] 建立新服務商: {service_id}")

        # 遷移 current_services
        if 'current_services' in legacy_data:
            result['current_services'] = legacy_data['current_services']

        result['model_services'] = new_services
        return result

    def _extract_legacy_providers(self, legacy_data: dict) -> list:
        """
        從更舊的設定格式（llm/vlm providers）提取服務資訊

        相容 v1.0 格式:
        {
            "llm": {"providers": {"zhipu": {...}, "custom": {...}}},
            "vlm": {"providers": {"zhipu": {...}}}
        }
        """
        services = []
        provider_map = {}  # 用於合併同一個 provider 的 llm 和 vlm 設定

        for service_type in ['llm', 'vlm']:
            if service_type not in legacy_data:
                continue
            providers = legacy_data[service_type].get('providers', {})

            for provider_name, provider_config in providers.items():
                api_key = provider_config.get('api_key', '').strip()
                if not api_key:
                    continue

                if provider_name not in provider_map:
                    provider_map[provider_name] = {
                        'id': provider_name,
                        'type': 'openai_compatible',
                        'name': provider_config.get('name', provider_name),
                        'base_url': provider_config.get('base_url', ''),
                        'api_key': api_key,
                        'llm_models': [],
                        'vlm_models': []
                    }

                # 新增模型資訊
                model_name = provider_config.get('model', '')
                if model_name:
                    models_key = f'{service_type}_models'
                    provider_map[provider_name][models_key].append({
                        'name': model_name,
                        'display_name': '',
                        'is_default': True,
                        'temperature': provider_config.get('temperature', 0.7),
                        'max_tokens': provider_config.get('max_tokens', 1000),
                        'top_p': provider_config.get('top_p', 0.9)
                    })

        services = list(provider_map.values())
        return services


    # ---統一儲存方法---
    def _save_with_version(self, file_path: str, data: dict, default_data: dict) -> bool:
        """
        儲存設定檔，自動處理版本號

        引數:
            file_path: 目標檔案路徑
            data: 要儲存的資料
            default_data: 預設設定（用於取得版本號）

        返回:
            bool: 儲存成功返回 True
        """
        try:
            # 確保版本號存在且在開頭
            version = data.get('__config_version') or default_data.get('__config_version', '2.0')
            data = {'__config_version': version, **{k: v for k, v in data.items() if k != '__config_version'}}

            with open(file_path, 'w', encoding='utf-8') as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            return True
        except Exception as e:
            self._log(f"儲存檔案失敗 [{os.path.basename(file_path)}]: {str(e)}")
            return False

    def _ensure_simple_config(self, file_path: str, default_data: dict, file_desc: str = "config") -> bool:
        """
        簡單確保設定檔存在（不進行版本管理和遷移）

        邏輯:
        - 檔案存在 → 跳過
        - 檔案不存在 → 建立預設設定（不含版本號）

        適用於: active_prompts.json, tags_user.json 等簡單設定檔
        """
        if os.path.exists(file_path):
            return False

        os.makedirs(os.path.dirname(file_path), exist_ok=True)

        try:
            # 移除版本號（這些檔案不需要版本管理）
            data_to_save = {k: v for k, v in default_data.items() if not k.startswith('__')}

            with open(file_path, 'w', encoding='utf-8') as f:
                json.dump(data_to_save, f, ensure_ascii=False, indent=2)
            self._log(f"[{file_desc}] 檔案不存在，建立預設設定...")
            return True
        except Exception as e:
            self._log(f"[{file_desc}] 建立預設設定失敗: {str(e)}")
            return False

    # ---設定檔確儲存在---
    def ensure_config_exists(self, file_path: str, default_data: dict, legacy_path: str = None, file_desc: str = "config") -> bool:
        """
        確保單個設定檔存在

        邏輯:
        1. 檔案存在 → 跳過（增量更新由 migrate_incremental_updates 處理）
        2. 檔案不存在 + 舊檔案存在 → 遷移舊檔案，與預設設定合併，新增版本號
        3. 檔案不存在 + 無舊檔案 → 建立預設設定

        引數:
            file_path: 目標檔案路徑
            default_data: 預設設定資料
            legacy_path: 舊版本檔案路徑（可選）
            file_desc: 檔案描述（用於日誌）

        返回:
            bool: True 表示建立了新檔案，False 表示檔案已存在
        """
        if os.path.exists(file_path):
            return False

        # 確保目錄存在
        os.makedirs(os.path.dirname(file_path), exist_ok=True)

        # 檢查是否有舊版本檔案
        if legacy_path and os.path.exists(legacy_path):
            try:
                with open(legacy_path, 'r', encoding='utf-8') as f:
                    legacy_data = json.load(f)

                # 與預設設定合併，補全缺失的欄位
                merged_data = self._merge_with_defaults(legacy_data, default_data, file_desc)
                self._save_with_version(file_path, merged_data, default_data)
                self._log(f"[{file_desc}] 從外掛目錄遷移舊檔案完成")
                return True
            except Exception as e:
                self._log(f"[{file_desc}] 遷移舊檔案失敗: {str(e)}，使用預設設定")

        # 建立預設設定
        self._log(f"[{file_desc}] 檔案不存在，建立預設設定...")
        self._save_with_version(file_path, default_data, default_data)
        return True

    def _merge_with_defaults(self, user_data: dict, default_data: dict, file_desc: str = "") -> dict:
        """
        將使用者資料與預設設定合併，補全缺失的欄位

        引數:
            user_data: 使用者資料（舊版本）
            default_data: 預設設定
            file_desc: 檔案描述（用於日誌）

        返回:
            合併後的資料
        """
        import copy
        result = copy.deepcopy(default_data)

        # 遞迴合併使用者資料到結果中（使用者資料優先）
        self._recursive_merge(result, user_data, file_desc)

        return result

    def _recursive_merge(self, base: dict, overlay: dict, file_desc: str = "", path: str = ""):
        """
        遞迴合併：將 overlay 的值覆蓋到 base 中（保留 base 的結構）

        策略:
        - overlay 中存在的鍵覆蓋 base 中的值
        - 如果都是 dict，遞迴合併
        - 跳過版本欄位（由 _save_with_version 處理）
        """
        for key, value in overlay.items():
            # 跳過版本欄位
            if key.startswith("__"):
                continue

            current_path = f"{path}.{key}" if path else key

            if key in base:
                if isinstance(base[key], dict) and isinstance(value, dict):
                    # 遞迴合併巢狀字典
                    self._recursive_merge(base[key], value, file_desc, current_path)
                else:
                    # 直接覆蓋（使用者值優先）
                    base[key] = value
            else:
                # overlay 中有但 base 中沒有的鍵，直接新增（使用者自訂內容）
                base[key] = value

    def ensure_all_configs_exist(self, default_configs: dict, legacy_dir: str):
        """
        確保所有設定檔存在

        引數:
            default_configs: 預設設定字典
            legacy_dir: 舊版本檔案目錄
        """
        # config.json（使用專用遷移方法）
        if 'config' in default_configs:
            self.ensure_config_json_exists(
                os.path.join(self.config_dir, "config.json"),
                default_configs['config'],
                os.path.join(legacy_dir, "config.json")
            )

        # system_prompts.json
        if 'system_prompts' in default_configs:
            self.ensure_config_exists(
                os.path.join(self.rules_dir, "system_prompts.json"),
                default_configs['system_prompts'],
                os.path.join(legacy_dir, "system_prompts.json"),
                "system_prompts.json"
            )

        # active_prompts.json 和 tags_user.json 不需要版本管理和遷移，
        # 直接在檔案不存在時建立預設設定
        self._ensure_simple_config(
            os.path.join(self.config_dir, "active_prompts.json"),
            default_configs.get('active_prompts', {}),
            "active_prompts.json"
        )

        self._ensure_simple_config(
            os.path.join(self.config_dir, "tags_user.json"),
            default_configs.get('tags_user', {"favorites": []}),
            "tags_user.json"
        )

        # kontext_presets.json
        if 'kontext_presets' in default_configs:
            self.ensure_config_exists(
                os.path.join(self.rules_dir, "kontext_presets.json"),
                default_configs['kontext_presets'],
                os.path.join(legacy_dir, "kontext_presets.json"),
                "kontext_presets.json"
            )

    def migrate_incremental_updates(self, default_configs):
        """
        執行增量更新：將預設設定中的新欄位新增到使用者設定中

        引數:
            default_configs: 包含各類預設設定的字典
                {
                    'config': ...,
                    'system_prompts': ...,
                    'kontext_presets': ...
                }
        """
        try:
            results = {}

            # 1. 更新 config.json
            if 'config' in default_configs:
                results['config_update'] = self._update_config_json(default_configs['config'])

            # 2. 更新 system_prompts.json
            if 'system_prompts' in default_configs:
                results['system_prompts_update'] = self._update_json_file(
                    os.path.join(self.rules_dir, "system_prompts.json"),
                    default_configs['system_prompts'],
                    "system_prompts"
                )

            # active_prompts.json 和 tags_user.json 不需要增量更新
            # （結構簡單，沒有版本管理需求）

            # 5. 更新 kontext_presets.json
            if 'kontext_presets' in default_configs:
                results['kontext_presets_update'] = self._update_json_file(
                    os.path.join(self.rules_dir, "kontext_presets.json"),
                    default_configs['kontext_presets'],
                    "kontext_presets"
                )

            return results

        except Exception as e:
            self._log(f"增量更新失敗: {str(e)}")
            return {}

    def _update_config_json(self, default_config):
        """
        處理 config.json 的增量更新 (帶版本檢查)

        合併策略（與其他設定檔統一）:
        1. 版本比對
        2. 根級欄位: 使用通用的 _deep_merge_defaults 補全
        3. model_services: 按 id 匹配，只補全使用者已有服務的缺失欄位（不追加新服務）
        4. 完成後同步版本號
        """
        user_config_path = os.path.join(self.config_dir, "config.json")
        if not os.path.exists(user_config_path):
            return False

        try:
            with open(user_config_path, 'r', encoding='utf-8') as f:
                user_config = json.load(f)

            # 取得版本號
            template_version = default_config.get('__config_version', '2.0')
            user_version = user_config.get('__config_version')  # 不設預設值

            # 如果使用者檔案沒有版本號，只補上版本號（靜默跳過）
            if user_version is None:
                user_config = {'__config_version': template_version, **user_config}
                with open(user_config_path, 'w', encoding='utf-8') as f:
                    json.dump(user_config, f, ensure_ascii=False, indent=2)
                return True

            # 版本比對：模板版本 <= 使用者版本時跳過
            cmp_result = self._compare_versions(template_version, user_version)
            if cmp_result <= 0:
                return False

            import copy

            # 1. 根級欄位補全（排除 model_services，單獨處理）
            for key, value in default_config.items():
                if key == "model_services":
                    continue  # model_services 單獨處理
                if key not in user_config:
                    user_config[key] = copy.deepcopy(value)
                    self._log(f"[config.json] 補全根欄位: {key}")
                elif isinstance(value, dict) and isinstance(user_config[key], dict):
                    # 遞迴合併巢狀字典（如 current_services）
                    self._deep_merge_defaults(user_config[key], value)

            # 2. model_services 按 id 匹配合並
            self._merge_model_services(user_config, default_config)

            # 更新版本號（重構字典確保版本號在開頭）
            user_config = {'__config_version': template_version, **{k: v for k, v in user_config.items() if k != '__config_version'}}

            with open(user_config_path, 'w', encoding='utf-8') as f:
                json.dump(user_config, f, ensure_ascii=False, indent=2)
            self._log(f"[config.json] 增量更新已完成 (v{user_version} -> v{template_version})")
            return True

        except Exception as e:
            self._log(f"[config.json] 更新檢查出錯: {str(e)}")
            return False

    def _merge_model_services(self, user_config, default_config):
        """
        按 id 匹配合並 model_services（完整策略）

        策略:
        - 補全使用者已有服務的缺失欄位
        - 追加模板中使用者不存在的服務商（版本更新時的新服務商）
        - 不覆蓋 llm_models/vlm_models（使用者自訂的模型列表）
        """
        if 'model_services' not in default_config:
            return

        if 'model_services' not in user_config:
            user_config['model_services'] = []

        # 構建使用者服務的 id 集合
        user_service_ids = {s.get('id') for s in user_config['model_services'] if s.get('id')}

        import copy

        # 1. 補全使用者已有服務的缺失欄位
        template_services_map = {
            s.get('id'): s for s in default_config['model_services'] if s.get('id')
        }

        for user_service in user_config['model_services']:
            service_id = user_service.get('id')
            if not service_id or service_id not in template_services_map:
                continue

            template_service = template_services_map[service_id]
            service_name = user_service.get('name', service_id)

            # 補全服務等級的缺失欄位
            for key, value in template_service.items():
                if key in ['llm_models', 'vlm_models']:
                    # 模型列表不補全（使用者自訂）
                    continue
                if key not in user_service:
                    user_service[key] = copy.deepcopy(value)
                    self._log(f"[config.json] 補全服務 '{service_name}' 欄位: {key}")

        # 2. 追加模板中使用者不存在的服務商
        for template_service in default_config['model_services']:
            service_id = template_service.get('id')
            if not service_id or service_id in user_service_ids:
                continue

            # 追加新服務商
            new_service = copy.deepcopy(template_service)
            user_config['model_services'].append(new_service)
            self._log(f"[config.json] 追加新服務商: {new_service.get('name', service_id)}")

    def _update_json_file(self, file_path, default_data, file_desc):
        """
        通用的 JSON 檔案增量更新 (帶版本檢查)

        邏輯:
        1. 檢查使用者檔案是否有版本號
        2. 如果沒有版本號，只補上目前模板版本號（跳過增量更新）
        3. 如果有版本號，比對模板版本和使用者版本
        4. 僅當模板版本 > 使用者版本時執行增量
        5. 增量完成後同步使用者版本號
        """
        if not os.path.exists(file_path):
            return False

        try:
            with open(file_path, 'r', encoding='utf-8') as f:
                user_data = json.load(f)

            # 取得版本號
            template_version = default_data.get('__config_version', '2.0')
            user_version = user_data.get('__config_version')  # 不設預設值

            # 如果使用者檔案沒有版本號，只補上版本號（靜默處理）
            if user_version is None:
                user_data = {'__config_version': template_version, **user_data}
                self._save_with_version(file_path, user_data, default_data)
                return True

            # 版本比對：模板版本 <= 使用者版本時跳過
            cmp_result = self._compare_versions(template_version, user_version)
            if cmp_result <= 0:
                return False

            # 執行深度合併
            modified = self._deep_merge_defaults(user_data, default_data)

            # ---特殊處理：system_prompts 規則內容覆蓋---
            if file_desc == "system_prompts":
                modified = self._overwrite_prompts_from_template(user_data, default_data) or modified

            # ---特殊處理：為 system_prompts 中的所有規則補全 category 和 showIn 欄位---
            if file_desc == "system_prompts":
                modified = self._ensure_prompts_have_category(user_data) or modified
                modified = self._ensure_prompts_have_show_in(user_data) or modified

            # 無論是否有欄位變更，都需要更新版本號（重構字典確保版本號在開頭）
            user_data = {'__config_version': template_version, **{k: v for k, v in user_data.items() if k != '__config_version'}}

            with open(file_path, 'w', encoding='utf-8') as f:
                json.dump(user_data, f, ensure_ascii=False, indent=2)
            self._log(f"[{file_desc}.json] 增量更新已完成 (v{user_version} -> v{template_version})")
            return True

        except Exception as e:
            self._log(f"[{file_desc}.json] 更新檢查出錯: {str(e)}")
            return False

    def _ensure_prompts_have_category(self, system_prompts_data):
        """
        確保 system_prompts 中的所有規則都有 category 欄位

        為所有規則型別（expand_prompts、vision_prompts、video_prompts）中的每個規則
        補全 category 欄位（預設值為空字串）

        返回是否發生了修改
        """
        modified = False

        # 需要處理的規則型別
        prompt_types = ['expand_prompts', 'vision_prompts', 'video_prompts']

        for prompt_type in prompt_types:
            if prompt_type not in system_prompts_data:
                continue

            prompts = system_prompts_data[prompt_type]
            if not isinstance(prompts, dict):
                continue

            for prompt_id, prompt_data in prompts.items():
                if not isinstance(prompt_data, dict):
                    continue

                # 為規則補全 category 欄位
                if 'category' not in prompt_data:
                    prompt_data['category'] = ''
                    modified = True

        return modified

    def _ensure_prompts_have_show_in(self, system_prompts_data):
        """
        確保 system_prompts 中的所有規則都有 showIn 欄位

        為所有規則型別（expand_prompts、vision_prompts、video_prompts）中的每個規則
        補全 showIn 欄位（預設值為 ["frontend", "node"]）

        返回是否發生了修改
        """
        modified = False

        # 需要處理的規則型別
        prompt_types = ['expand_prompts', 'vision_prompts', 'video_prompts']

        for prompt_type in prompt_types:
            if prompt_type not in system_prompts_data:
                continue

            prompts = system_prompts_data[prompt_type]
            if not isinstance(prompts, dict):
                continue

            for prompt_id, prompt_data in prompts.items():
                if not isinstance(prompt_data, dict):
                    continue

                # 為規則補全 showIn 欄位
                if 'showIn' not in prompt_data:
                    prompt_data['showIn'] = ["frontend", "node"]
                    modified = True

        return modified

    def _overwrite_prompts_from_template(self, user_data, template_data):
        """
        用模板中的規則內容覆蓋使用者設定中的同名規則

        當版本更新時（模板版本 > 使用者版本），將模板中的規則內容
        完整覆蓋到使用者設定中的對應規則，確保內建規則保持最新。

        覆蓋策略:
        - 僅覆蓋模板和使用者設定中都存在的同名規則
        - 使用者自訂的規則（模板中不存在）保持不變
        - 模板中新增的規則由 _deep_merge_defaults 處理

        返回是否發生了修改
        """
        import copy
        modified = False

        # 需要處理的規則型別
        prompt_types = ['expand_prompts', 'vision_prompts', 'video_prompts', 'translate_prompts']

        for prompt_type in prompt_types:
            # 檢查模板中是否有該型別
            if prompt_type not in template_data:
                continue

            template_prompts = template_data[prompt_type]
            if not isinstance(template_prompts, dict):
                continue

            # 檢查使用者設定中是否有該型別
            if prompt_type not in user_data:
                continue

            user_prompts = user_data[prompt_type]
            if not isinstance(user_prompts, dict):
                continue

            # 遍歷模板中的每個規則
            for prompt_id, template_prompt in template_prompts.items():
                if not isinstance(template_prompt, dict):
                    continue

                # 檢查使用者設定中是否存在同名規則
                if prompt_id in user_prompts:
                    # 用模板內容完整覆蓋使用者規則
                    user_prompts[prompt_id] = copy.deepcopy(template_prompt)
                    modified = True
                    self._log(f"[system_prompts] 覆蓋規則: {template_prompt.get('name', prompt_id)}")

        return modified

    def _deep_merge_defaults(self, user_data, default_data):
        """
        遞迴將 default_data 中的缺失欄位合併到 user_data

        合併策略:
        - dict: 遞迴合併，補全缺失的鍵
        - list: 將模板中不存在於使用者列表的新元素追加到末尾

        返回是否發生了修改
        """
        modified = False
        import copy

        # ---處理字典型別---
        if isinstance(user_data, dict) and isinstance(default_data, dict):
            for key, value in default_data.items():
                if key not in user_data:
                    # 欄位不存在，直接新增
                    user_data[key] = copy.deepcopy(value)
                    modified = True
                else:
                    # 欄位存在，遞迴檢查
                    if self._deep_merge_defaults(user_data[key], value):
                        modified = True

        # ---處理陣列型別---
        elif isinstance(user_data, list) and isinstance(default_data, list):
            # 將模板陣列中不存在於使用者陣列的元素追加到末尾
            for item in default_data:
                if item not in user_data:
                    user_data.append(copy.deepcopy(item))
                    modified = True

        return modified

    def migrate_tags_json_to_csv(self):
        """
        遷移舊版 JSON 標籤到 CSV 格式

        遷移邏輯:
        1. 檢查 tags 目錄是否為空
        2. 如果為空，讀取外掛 config 目錄下的 tags.json 和 tags_user.json
        3. tags.json → 轉換為 "默认标签.csv"
        4. tags_user.json → 轉換為 "用户标签.csv"

        CSV 格式: 標籤名\t標籤值\t一級分類\t二級分類\t三級分類\t四級分類
        """
        try:
            # 1. 檢查是否需要遷移
            if not self._should_migrate_tags():
                return False

            # 2. 讀取 JSON 檔案
            tags_data, user_tags_data = self._load_legacy_tags_json()

            migrated_count = 0

            # ---處理 tags.json → 默认标签.csv---
            if tags_data:
                csv_rows = []
                self._extract_tags_recursive(tags_data, [], csv_rows)

                if csv_rows:
                    csv_filename = "默认标签.csv"
                    self._write_tags_csv(csv_rows, csv_filename)
                    self._log(f"[tags.json] ✅ 成功遷移 {len(csv_rows)} 個標籤到 {csv_filename}")
                    migrated_count += len(csv_rows)

            # ---處理 tags_user.json → 用户标签.csv---
            if user_tags_data:
                csv_rows = []
                # tags_user.json 是2層結構: {分類: {標籤名: 標籤值}}
                for category, tags in user_tags_data.items():
                    if not isinstance(tags, dict):
                        continue

                    for tag_name, tag_value in tags.items():
                        # CSV 行: [標籤名, 標籤值, 一級分類, 二級分類, 三級分類, 四級分類]
                        row = [
                            tag_name,
                            tag_value,
                            category,
                            "",  # 二級分類（空）
                            "",  # 三級分類（空）
                            ""   # 四級分類（空）
                        ]
                        csv_rows.append(row)

                if csv_rows:
                    csv_filename = "用户标签.csv"
                    self._write_tags_csv(csv_rows, csv_filename)
                    self._log(f"[tags_user.json] ✅ 成功遷移 {len(csv_rows)} 個標籤到 {csv_filename}")
                    migrated_count += len(csv_rows)

            # ---如果兩個檔案都不存在，嘗試從模板建立預設標籤---
            if not tags_data and not user_tags_data:
                template_path = os.path.join(self.plugin_dir, "config", "tags_template.json")
                if os.path.exists(template_path):
                    try:
                        with open(template_path, 'r', encoding='utf-8') as f:
                            template_data = json.load(f)

                        csv_rows = []
                        self._extract_tags_recursive(template_data, [], csv_rows)

                        if csv_rows:
                            csv_filename = "默认标签.csv"
                            self._write_tags_csv(csv_rows, csv_filename)
                            self._log(f"✨ 檢測到全新環境，已基於模板建立初始標籤檔案: {csv_filename}")
                            return True
                    except Exception as e:
                        self._log(f"❗ 從模板建立初始標籤失敗: {str(e)}")

                # 模板讀取失敗或不存在時的最後保底
                csv_rows = [["歡迎使用提示詞小助手", "", "指南", "開始", "", ""]]
                csv_filename = "默认标签.csv"
                self._write_tags_csv(csv_rows, csv_filename)
                self._log(f"✨ 已建立簡易初始標籤檔案: {csv_filename}")
                return True

            return migrated_count > 0

        except Exception as e:
            self._log(f"[tags] ❗ 標籤遷移失敗: {str(e)}")
            return False

    def _should_migrate_tags(self):
        """檢查是否需要遷移標籤"""
        # 檢查 tags 目錄是否存在
        if not os.path.exists(self.tags_dir):
            return True

        # 檢查是否有 CSV 檔案
        try:
            csv_files = [f for f in os.listdir(self.tags_dir) if f.endswith('.csv')]
            return len(csv_files) == 0
        except Exception:
            return True

    def _load_legacy_tags_json(self):
        """
        載入舊版 JSON 標籤檔案

        返回:
            (tags_data, user_tags_data) 元組
        """
        tags_data = None
        user_tags_data = None

        # 讀取 tags.json
        legacy_tags_path = os.path.join(self.legacy_config_dir, "tags.json")
        if os.path.exists(legacy_tags_path):
            try:
                with open(legacy_tags_path, 'r', encoding='utf-8') as f:
                    tags_data = json.load(f)
            except Exception as e:
                self._log(f"❗ 讀取 tags.json 失敗: {str(e)}")

        # 讀取 tags_user.json
        legacy_user_tags_path = os.path.join(self.legacy_config_dir, "tags_user.json")
        if os.path.exists(legacy_user_tags_path):
            try:
                with open(legacy_user_tags_path, 'r', encoding='utf-8') as f:
                    user_tags_data = json.load(f)
            except Exception as e:
                self._log(f"❗ 讀取 tags_user.json 失敗: {str(e)}")

        return tags_data, user_tags_data

    def _extract_tags_recursive(self, data, categories, csv_rows):
        """
        遞迴提取標籤資料

        根據巢狀深度判斷是分類還是標籤：
        - 如果值是字串，則為標籤（鍵=標籤名，值=標籤值）
        - 如果值是字典，則為分類，繼續遞迴

        引數:
            data: 目前層級的資料字典
            categories: 目前路徑上的分類列表（最多4級）
            csv_rows: 結果列表，用於收集CSV行
        """
        for key, value in data.items():
            if isinstance(value, str):
                # 值是字串，說明目前鍵是標籤名，值是標籤值
                # 構建CSV行：[標籤名, 標籤值, 一級分類, 二級分類, 三級分類, 四級分類]
                row = [key, value]

                # 填充分類（共4級，不足的補空字串）
                for i in range(4):
                    if i < len(categories):
                        row.append(categories[i])
                    else:
                        row.append("")

                csv_rows.append(row)

            elif isinstance(value, dict):
                # 值是字典，說明目前鍵是分類名，繼續遞迴
                # 限制最多4級分類，超過則忽略更深層級
                if len(categories) < 4:
                    new_categories = categories + [key]
                    self._extract_tags_recursive(value, new_categories, csv_rows)
                else:
                    # 超過4級分類，記錄警告並跳過
                    self._log(f"⚠️ 分類層級超過4級，已忽略: {' → '.join(categories)} → {key}")

    def _write_tags_csv(self, csv_rows, filename):
        """
        寫入 CSV 檔案

        引數:
            csv_rows: CSV 行資料
            filename: 檔名
        """
        csv_path = os.path.join(self.tags_dir, filename)

        # 確保目錄存在
        os.makedirs(self.tags_dir, exist_ok=True)

        # 寫入 CSV 檔案（使用 utf-8-sig 編碼，相容 Excel）
        with open(csv_path, 'w', newline='', encoding='utf-8-sig') as f:
            writer = csv.writer(f)
            # 寫入表頭
            writer.writerow(['標籤名', '標籤值', '一級分類', '二級分類', '三級分類', '四級分類'])
            # 寫入資料
            writer.writerows(csv_rows)

    # --- Config.json 遷移 ---

    def migrate_config_api_keys(self):
        """
        遷移舊版 config.json 中的 API Key 到新版設定

        遷移邏輯:
        1. 檢查使用者設定目錄的 config.json 是否存在
        2. 如果不存在，讀取外掛 config 目錄下的 config.json
        3. 提取 API Key 並遷移到新版設定（v2.0 model_services 格式）

        提取的 API Key:
        - llm.providers: zhipu, siliconflow, custom 的 api_key
        - vlm.providers: zhipu, siliconflow, custom 的 api_key
        """
        try:
            # 1. 檢查是否需要遷移
            user_config_path = os.path.join(self.config_dir, "config.json")
            if os.path.exists(user_config_path):
                return False

            # 2. 讀取舊版 config.json
            legacy_config_path = os.path.join(self.legacy_config_dir, "config.json")
            if not os.path.exists(legacy_config_path):
                return False

            # 3. 載入舊版設定
            with open(legacy_config_path, 'r', encoding='utf-8') as f:
                legacy_config = json.load(f)

            self._log(f"[config.json] 找到舊版設定，準備遷移到 v2.0 格式")

            # 4. 將完整的舊版設定儲存到臨時檔案，供 config_manager 轉換
            migration_data_path = os.path.join(self.config_dir, ".migration_legacy_config.json")
            os.makedirs(self.config_dir, exist_ok=True)

            with open(migration_data_path, 'w', encoding='utf-8') as f:
                json.dump(legacy_config, f, ensure_ascii=False, indent=2)

            return True

        except Exception as e:
            self._log(f"❗ config.json 遷移失敗: {str(e)}")
            return False

    def _extract_api_keys_from_legacy_config(self, legacy_config):
        """
        從舊版 config.json 提取 API Key

        引數:
            legacy_config: 舊版設定字典

        返回:
            提取的 API Key 字典
        """
        api_keys = {}

        # 提取 LLM API Key
        if 'llm' in legacy_config and 'providers' in legacy_config['llm']:
            llm_providers = legacy_config['llm']['providers']
            api_keys['llm'] = {}

            for provider_name in ['zhipu', 'siliconflow', 'custom']:
                if provider_name in llm_providers:
                    api_key = llm_providers[provider_name].get('api_key', '')
                    if api_key:
                        api_keys['llm'][provider_name] = api_key
                        self._log(f"提取 LLM {provider_name} API Key")

        # 提取 VLM API Key
        if 'vlm' in legacy_config and 'providers' in legacy_config['vlm']:
            vlm_providers = legacy_config['vlm']['providers']
            api_keys['vlm'] = {}

            for provider_name in ['zhipu', 'siliconflow', 'custom']:
                if provider_name in vlm_providers:
                    api_key = vlm_providers[provider_name].get('api_key', '')
                    if api_key:
                        api_keys['vlm'][provider_name] = api_key
                        self._log(f"提取 VLM {provider_name} API Key")

        return api_keys


def run_migrations(plugin_dir, user_base_dir, logger=None, default_configs=None):
    """
    執行所有遷移任務

    執行順序:
    1. 確保所有設定檔存在（缺則建立/遷移）
    2. 執行舊版 API Key 遷移
    3. 執行增量更新（版本比對後按需執行）

    引數:
        plugin_dir: 外掛目錄路徑
        user_base_dir: 使用者設定基礎目錄
        logger: 日誌函式（可選）
        default_configs: 預設設定字典（用於建立預設檔案和增量更新）

    返回:
        遷移結果字典
    """
    tool = MigrationTool(plugin_dir, user_base_dir, logger)
    legacy_dir = os.path.join(plugin_dir, "config")

    results = {
        'configs_created': False,
        'tags_migration': False,
        'config_migration': False,
        'incremental_updates': {}
    }

    # 1. 確保所有設定檔存在
    if default_configs:
        tool.ensure_all_configs_exist(default_configs, legacy_dir)
        results['configs_created'] = True

    # 2. 執行舊版 API Key 遷移
    results['config_migration'] = tool.migrate_config_api_keys()
    results['tags_migration'] = tool.migrate_tags_json_to_csv()

    # 3. 執行增量更新（版本比對後按需執行）
    if default_configs:
        results['incremental_updates'] = tool.migrate_incremental_updates(default_configs)

    return results
