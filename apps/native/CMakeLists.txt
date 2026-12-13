cmake_minimum_required(VERSION 3.15)

set(BOREALIS_DIR ${CMAKE_CURRENT_SOURCE_DIR}/library/borealis)
set(BOREALIS_LIBRARY ${BOREALIS_DIR}/library)

include(${BOREALIS_LIBRARY}/cmake/commonOption.cmake)

option(ZHENFLOW_CLIENT "Build ZhenFlow V4 client" ON)
option(USE_SHARED_LIB "Whether to use shared libs provided by system" OFF)
option(USE_SYSTEM_CURL "" ${USE_SHARED_LIB})
option(USE_SYSTEM_CPR "" ${USE_SHARED_LIB})
option(USE_SYSTEM_QRCODEGEN "" ${USE_SHARED_LIB})
option(USE_SYSTEM_FMT "" ${USE_SHARED_LIB})
option(USE_SYSTEM_TINYXML2 "" ${USE_SHARED_LIB})
option(USE_SYSTEM_SDL2 "" ${USE_SHARED_LIB})
option(USE_SYSTEM_GLFW "" OFF)
option(DISABLE_OPENCC "Disable OpenCC conversion" ON)
option(DISABLE_WEBP "Disable libwebp decoding" OFF)
option(MPV_SW_RENDER "Using CPU to draw videos" OFF)
option(DEBUG_SANITIZER "Turn on sanitizers (debug build only)" OFF)

if (MPV_SW_RENDER)
    list(APPEND APP_PLATFORM_OPTION -DMPV_SW_RENDER)
endif ()

include(${CMAKE_CURRENT_SOURCE_DIR}/cmake/extra.cmake)
include(${BOREALIS_LIBRARY}/cmake/toolchain.cmake)

git_info(GIT_TAG_VERSION GIT_TAG_SHORT)
list(APPEND APP_PLATFORM_OPTION -DBUILD_TAG_VERSION=${GIT_TAG_VERSION} -DBUILD_TAG_SHORT=${GIT_TAG_SHORT})

add_definitions(-DFONS_HASH_LUT_SIZE=4096)

project(ZhenFlow)
set(VERSION_MAJOR "0")
set(VERSION_MINOR "2")
set(VERSION_REVISION "11")
set(PROJECT_AUTHOR "ZhenFlow")
set(PACKAGE_NAME cn.zhenflow.native)
set(PROJECT_ICON ${CMAKE_CURRENT_SOURCE_DIR}/resources/icon/icon.jpg)
set(PROJECT_RESOURCES ${CMAKE_CURRENT_SOURCE_DIR}/resources)
set(APP_VERSION "${VERSION_MAJOR}.${VERSION_MINOR}")
if (VERSION_REVISION GREATER 0)
    string(APPEND APP_VERSION ".${VERSION_REVISION}")
endif ()
set(CMAKE_MODULE_PATH ${CMAKE_MODULE_PATH} "${CMAKE_CURRENT_SOURCE_DIR}/cmake/")

find_package(Threads REQUIRED)
list(APPEND APP_PLATFORM_LIB ${CMAKE_THREAD_LIBS_INIT})

if (PLATFORM_DESKTOP)
    find_package(MPV REQUIRED)
    list(APPEND APP_PLATFORM_INCLUDE ${MPV_INCLUDE_DIR})
    list(APPEND APP_PLATFORM_LIB ${MPV_LIBRARY})

    find_package(WebP)
    if (WebP_FOUND AND NOT DISABLE_WEBP)
        list(APPEND APP_PLATFORM_OPTION -DUSE_WEBP)
        list(APPEND APP_PLATFORM_INCLUDE ${WebP_INCLUDE_DIRS})
        list(APPEND APP_PLATFORM_LIB ${WebP_LIBRARY})
    endif ()
else ()
    find_package(PkgConfig REQUIRED)
    pkg_search_module(MPV REQUIRED mpv)
    list(APPEND APP_PLATFORM_INCLUDE ${MPV_INCLUDE_DIRS})
    list(APPEND APP_PLATFORM_LIB ${MPV_STATIC_LIBRARIES})
    link_directories(${MPV_LIBRARY_DIRS})

    pkg_search_module(LIBWEBP QUIET libwebp)
    if (LIBWEBP_FOUND AND NOT DISABLE_WEBP)
        list(APPEND APP_PLATFORM_INCLUDE ${LIBWEBP_INCLUDE_DIRS})
        list(APPEND APP_PLATFORM_LIB ${LIBWEBP_LIBRARIES})
        list(APPEND APP_PLATFORM_OPTION -DUSE_WEBP)
        link_directories(${LIBWEBP_LIBRARY_DIRS})
    endif ()
endif ()

list(APPEND APP_PLATFORM_OPTION
    -DBUILD_PACKAGE_NAME=${PACKAGE_NAME}
    -DBUILD_VERSION_MAJOR=${VERSION_MAJOR}
    -DBUILD_VERSION_MINOR=${VERSION_MINOR}
    -DBUILD_VERSION_REVISION=${VERSION_REVISION}
)

if (USE_LIBROMFS)
    add_libromfs(${PROJECT_NAME} ${PROJECT_RESOURCES})
endif ()

if (CUSTOM_RESOURCES_DIR)
    set(BRLS_RESOURCES_DIR ${CUSTOM_RESOURCES_DIR})
else ()
    set(BRLS_RESOURCES_DIR ".")
endif ()

file(GLOB_RECURSE MAIN_SRC zhenflow_client/src/*.cpp)
if (PLATFORM_SWITCH)
    set(CPR_CURL_NOSIGNAL ON CACHE BOOL "" FORCE)
    list(APPEND APP_PLATFORM_LINK_OPTION -Wl,--wrap=socket)
    list(APPEND APP_PLATFORM_LIB mbedcrypto)
    list(APPEND MAIN_SRC ${BOREALIS_LIBRARY}/lib/platforms/switch/switch_wrapper.c)
endif ()

add_subdirectory(library)

program_target(${PROJECT_NAME} "${MAIN_SRC}")
target_compile_definitions(${PROJECT_NAME} PRIVATE ZF_APP_VERSION="${APP_VERSION}")
set_target_properties(${PROJECT_NAME} PROPERTIES
    CXX_STANDARD 17
    UNITY_BUILD ${BRLS_UNITY_BUILD}
)

if (PLATFORM_DESKTOP)
    if (NOT USE_LIBROMFS)
        add_custom_target(${PROJECT_NAME}.data
            COMMAND "${CMAKE_COMMAND}" -E copy_directory ${PROJECT_RESOURCES} ${CMAKE_BINARY_DIR}/resources
        )
        add_dependencies(${PROJECT_NAME} ${PROJECT_NAME}.data)
    endif ()
elseif (PLATFORM_SWITCH)
    find_file(ZF_CA_BUNDLE ca-certificates.crt PATHS /etc/ssl/certs NO_CMAKE_FIND_ROOT_PATH REQUIRED)
    set(BUILD_FONT_DIR ${CMAKE_BINARY_DIR}/resources/font)
    if (USE_DEKO3D)
        gen_dksh("${CMAKE_BINARY_DIR}/dksh_shaders")
        set(ZF_COPY_DKSH COMMAND ${CMAKE_COMMAND} -E copy_directory "${CMAKE_BINARY_DIR}/dksh_shaders" "${CMAKE_BINARY_DIR}/resources/shaders")
    else ()
        set(ZF_COPY_DKSH "")
    endif ()
    # Keep switch_font.ttf (Source Han Sans CN) + emoji.ttf inside romfs so Chinese
    # renders cleanly on ALL Switch regions AND on emulators without NAND fonts.
    add_custom_target(${PROJECT_NAME}.nro
        DEPENDS ${PROJECT_NAME}
        COMMAND ${NX_NACPTOOL_EXE} --create ${PROJECT_NAME} ${PROJECT_AUTHOR} ${APP_VERSION} ${PROJECT_NAME}.nacp
        COMMAND ${CMAKE_COMMAND} -E copy_directory ${PROJECT_RESOURCES} ${CMAKE_BINARY_DIR}/resources
        ${ZF_COPY_DKSH}
        COMMAND ${CMAKE_COMMAND} -E remove -f ${BUILD_FONT_DIR}/*.txt ${BUILD_FONT_DIR}/keymap*.ttf
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${ZF_CA_BUNDLE} ${CMAKE_BINARY_DIR}/resources/ca-certificates.crt
        COMMAND ${NX_ELF2NRO_EXE} ${PROJECT_NAME}.elf ${PROJECT_NAME}.nro --icon=${PROJECT_ICON}
            --nacp=${PROJECT_NAME}.nacp --romfsdir=${CMAKE_BINARY_DIR}/resources
        ALL
    )
endif ()

target_include_directories(${PROJECT_NAME} PRIVATE zhenflow_client/include ${APP_PLATFORM_INCLUDE})
target_compile_options(${PROJECT_NAME} PRIVATE -ffunction-sections -fdata-sections -Wunused-variable ${APP_PLATFORM_OPTION})
target_link_libraries(${PROJECT_NAME} PRIVATE zhenflowLibExtra borealis z ${APP_PLATFORM_LIB})
target_link_options(${PROJECT_NAME} PRIVATE ${APP_PLATFORM_LINK_OPTION})
