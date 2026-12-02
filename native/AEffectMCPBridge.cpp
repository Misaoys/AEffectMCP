#define NOMINMAX
#include <Windows.h>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>

#include "AEConfig.h"
#include "AE_GeneralPlug.h"
#include "SPBasic.h"

namespace {
namespace fs = std::filesystem;
const SPBasicSuite* basic = nullptr;
AEGP_Command command = 0;

template<class Suite>
class SuiteRef {
public:
    SuiteRef(const char* name, int version) : name_(name), version_(version) {
        const void* raw = nullptr;
        if (basic->AcquireSuite(name, version, &raw) == kSPNoError) {
            suite_ = static_cast<const Suite*>(raw);
        }
    }
    ~SuiteRef() {
        if (suite_) basic->ReleaseSuite(name_, version_);
    }
    SuiteRef(const SuiteRef&) = delete;
    SuiteRef& operator=(const SuiteRef&) = delete;
    explicit operator bool() const { return suite_ != nullptr; }
    const Suite* operator->() const { return suite_; }

private:
    const char* name_;
    int version_;
    const Suite* suite_ = nullptr;
};

bool identifier(const std::string& text) {
    return !text.empty() && text.size() <= 128 &&
        text.find_first_not_of("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._-$") == std::string::npos;
}

std::string activeItem() {
    SuiteRef<AEGP_ItemSuite9> items(kAEGPItemSuite, kAEGPItemSuiteVersion9);
    if (!items) return R"("success":false,"error":"AEGP Item Suite 9 unavailable")";
    AEGP_ItemH item = nullptr;
    if (items->AEGP_GetActiveItem(&item) != A_Err_NONE) return R"("success":false,"error":"AEGP_GetActiveItem failed")";
    if (!item) return R"("success":true,"data":{"id":null,"type":null})";
    A_long id = 0;
    AEGP_ItemType type{};
    if (items->AEGP_GetItemID(item, &id) != A_Err_NONE || items->AEGP_GetItemType(item, &type) != A_Err_NONE) {
        return R"("success":false,"error":"AEGP item identity read failed")";
    }
    return R"("success":true,"data":{"id":)" + std::to_string(id) + R"(,"type":)" + std::to_string(type) + "}";
}

std::string execute(const std::string& method, const std::string& args) {
    if (args != "{}") return R"("success":false,"error":"This reference adapter expects empty args")";
    if (method == "project.activeItem") return activeItem();
    if (method == "host.suites") {
        SuiteRef<AEGP_ItemSuite9> items(kAEGPItemSuite, kAEGPItemSuiteVersion9);
        SuiteRef<AEGP_StreamSuite6> streams(kAEGPStreamSuite, kAEGPStreamSuiteVersion6);
        return std::string(R"("success":true,"data":{"itemSuite9":)") + (items ? "true" : "false") +
            R"(,"streamSuite6":)" + (streams ? "true" : "false") + "}";
    }
    return R"("success":false,"error":"Unknown native bridge method")";
}

void dispatch() {
    wchar_t buffer[32768]{};
    const DWORD length = GetEnvironmentVariableW(L"AE_MCP_NATIVE_REQUEST", buffer, static_cast<DWORD>(std::size(buffer)));
    if (!length || length >= std::size(buffer)) return;
    const fs::path request(buffer);
    if (!request.is_absolute() || request.filename() != L"native-bridge.request") return;
    std::error_code error;
    const auto size = fs::file_size(request, error);
    if (error || size > 129000) return;
    std::ifstream input(request, std::ios::binary);
    std::string header, run, method, args;
    if (!std::getline(input, header) || !std::getline(input, run) || !std::getline(input, method) || !std::getline(input, args) ||
        header != "AEffectMCP/1" || !identifier(run) || !identifier(method) || request.parent_path().filename().string() != run) return;
    const auto output = request.parent_path() / L"native-result.json";
    const auto temporary = request.parent_path() / L"native-result.tmp";
    std::ofstream result(temporary, std::ios::binary | std::ios::trunc);
    result << R"({"schemaVersion":1,"runId":")" << run << R"(","method":")" << method << R"(",)" << execute(method, args) << "}";
    result.close();
    if (result) MoveFileExW(temporary.c_str(), output.c_str(), MOVEFILE_WRITE_THROUGH);
}

A_Err onCommand(AEGP_GlobalRefcon, AEGP_CommandRefcon, AEGP_Command received, AEGP_HookPriority,
                A_Boolean alreadyHandled, A_Boolean* handled) {
    if (received != command || alreadyHandled) return A_Err_NONE;
    *handled = TRUE;
    try { dispatch(); }
    catch (...) { return A_Err_GENERIC; }
    return A_Err_NONE;
}

A_Err updateMenu(AEGP_GlobalRefcon, AEGP_UpdateMenuRefcon, AEGP_WindowType) {
    SuiteRef<AEGP_CommandSuite1> commands(kAEGPCommandSuite, kAEGPCommandSuiteVersion1);
    return commands ? commands->AEGP_EnableCommand(command) : A_Err_GENERIC;
}
}

extern "C" __declspec(dllexport) A_Err EntryPointFunc(SPBasicSuite* suites, A_long, A_long, AEGP_PluginID plugin,
                                                     AEGP_GlobalRefcon*) {
    basic = suites;
    SuiteRef<AEGP_CommandSuite1> commands(kAEGPCommandSuite, kAEGPCommandSuiteVersion1);
    SuiteRef<AEGP_RegisterSuite5> hooks(kAEGPRegisterSuite, kAEGPRegisterSuiteVersion5);
    if (!commands || !hooks) return A_Err_GENERIC;
    auto error = commands->AEGP_GetUniqueCommand(&command);
    if (!error) error = commands->AEGP_InsertMenuCommand(command, "AEffectMCP Native Bridge", AEGP_Menu_WINDOW, AEGP_MENU_INSERT_SORTED);
    if (!error) error = hooks->AEGP_RegisterCommandHook(plugin, AEGP_HP_BeforeAE, command, onCommand, nullptr);
    if (!error) error = hooks->AEGP_RegisterUpdateMenuHook(plugin, updateMenu, nullptr);
    if (!error) error = commands->AEGP_EnableCommand(command);
    return error;
}
